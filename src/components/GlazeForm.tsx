import { useState, useEffect, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { auth } from '../lib/firebase';
import { glazeRepo, toMillis, sanitizeFirestore as sanitizeForFirestore, isCatalogStatus, uploadGlazeImage, GlazeConflictError } from '../lib/glazesRepo';
import { Glaze, GlazeCopy, RecipeItem, GlazeStatus } from '../types';
import { STATUS_LABELS, ATMOSPHERE_OPTIONS } from '../constants';
import GlazeTechModules from './GlazeTechModules';
import { motion, AnimatePresence } from 'motion/react';
import { Save, Plus, Trash2, Info, Image as ImageIcon, AlertCircle, Loader2 as Spinner, Upload, FileInput, Copy, CheckCircle2, RefreshCcw, ChevronDown, FolderOpen, ArrowLeft } from 'lucide-react';
import { cn, parseAmountInput } from '../lib/utils';
import RecalculoModal from './RecalculoModal';
import ConflictModal from './ConflictModal';
import DataNoticeBanner, { type DataNotice } from './DataNoticeBanner';
import { buildRecalculatedRecipe, RecalcResult } from '../lib/recalcEngine';
import { extractRecipeFromImage, extractionToRecipe } from '../lib/recipeExtractor';
import {
  buildGlazeFromRecipeSheet,
  extractRecipeItems as extractRecipeItemsShared,
  hasMaterialColumn,
  hasNameColumn,
  parseExcelAmount,
  type TableColumn,
} from '../lib/excelRecipes';

// Firestore rechaza un documento de más de 1 MiB. La foto principal y las
// copias de galería comparten ese presupuesto, así que se valida el blob
// comprimido antes de escribir en lugar de fallar al guardar.
const MAX_IMAGE_BYTES = 900 * 1024;

// Tope real de Firestore para un documento. Las fotos incrustadas consumen
// este presupuesto junto con el resto de campos, así que conviene avisar
// antes de alcanzarlo en lugar de dejar que falle el guardado.
const FIRESTORE_DOC_LIMIT_BYTES = 1024 * 1024;

/**
 * Campo de cantidad de un material.
 *
 * Guarda el texto que se está escribiendo y solo lo convierte a número al
 * salir del campo. Parsear en cada pulsación impedía escribir decimales: al
 * teclear "0" el valor era 0, que se pintaba como celda vacía, así que el cero
 * desaparecía; y al teclear la coma o el punto, un input de número entrega la
 * cadena vacía y la pulsación se perdía. El resultado era que "0,2" era
 * imposible de escribir y había que usar las flechitas del spinner.
 */
const AmountInput = ({
  value,
  onCommit,
  label,
}: {
  value: number;
  onCommit: (next: number) => void;
  label: string;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === 0 ? '' : String(value));

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={shown}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (draft === null) return;
        onCommit(parseAmountInput(draft));
        setDraft(null);
      }}
      className="w-20 rounded-xl border border-[#E6E6E6] bg-[#F5F5F5] px-3 py-2.5 text-right text-sm outline-none focus:border-[#1A1A1A] focus:bg-white sm:w-24 sm:px-4"
      placeholder="0.0"
    />
  );
};

/** Tamaño aproximado en bytes de una imagen incrustada como data-URL. */
const dataUrlBytes = (value: string): number => {
  const comma = value.indexOf(',');
  if (comma < 0) return 0;
  return Math.floor((value.length - comma - 1) * 0.75);
};

/**
 * Resumen de lo que ocupan las fotos dentro de la ficha. Devuelve null si no
 * hay ninguna, y un texto de aviso cuando se acerca al límite del documento.
 */
const describeEmbeddedPhotos = (
  mainImage: string,
  gallery: string[] | undefined,
): { text: string; warning: boolean } | null => {
  const values = [mainImage, ...(gallery || [])].filter((value): value is string => !!value);
  const embedded = values.filter(value => value.startsWith('data:'));
  if (embedded.length === 0) return null;

  const bytes = embedded.reduce((sum, value) => sum + dataUrlBytes(value), 0);
  const kb = Math.round(bytes / 1024);
  const limitKb = Math.round(FIRESTORE_DOC_LIMIT_BYTES / 1024);
  const photos = `${embedded.length} foto${embedded.length === 1 ? '' : 's'}`;

  if (bytes >= FIRESTORE_DOC_LIMIT_BYTES * 0.8) {
    return {
      text: `Las fotos van dentro de la ficha y ya ocupan ${kb} KB de ${limitKb} KB. Si el guardado falla, quita alguna foto.`,
      warning: true,
    };
  }

  return {
    text: `Las ${photos} van dentro de la ficha: ${kb} KB de ${limitKb} KB disponibles.`,
    warning: false,
  };
};

interface GlazeFormProps {
  glazeId: string | null;
  initialCopyIndex?: number | null;
  onCancel: () => void;
  onSuccess: (status?: GlazeStatus) => void;
  onDelete: (id: string) => void;
  /** Solo un admin puede borrar la ficha entera (lo exigen las reglas). */
  canDeleteGlaze?: boolean;
}

const CATEGORIES = {
  finish: [
    { label: 'Brillante', code: 'BR' },
    { label: 'Semi-brillante', code: 'SB' },
    { label: 'Mate', code: 'MT' },
    { label: 'Satinado', code: 'ST' },
    { label: 'Opaco', code: 'OP' },
    { label: 'Translúcido', code: 'TR' },
    { label: 'Cristalino', code: 'CR' },
    { label: 'Moteado', code: 'SP' },
    { label: 'Texturizado', code: 'TX' },
    { label: 'Reactivo', code: 'RV' }
  ],
  color: [
    { label: 'Blanco', code: 'B' },
    { label: 'Negro', code: 'N' },
    { label: 'Gris', code: 'G' },
    { label: 'Azul', code: 'A' },
    { label: 'Verde', code: 'V' },
    { label: 'Rojo', code: 'R' },
    { label: 'Marrón', code: 'M' },
    { label: 'Amarillo', code: 'Y' },
    { label: 'Naranja', code: 'O' },
    { label: 'Púrpura', code: 'P' },
    { label: 'Tierra / terracota', code: 'T' },
    { label: 'Crema / beige', code: 'C' },
    { label: 'Transparente', code: 'TR' }
  ],
  usage: [
    { label: 'Apto para vajilla / food safe', code: 'FS' },
    { label: 'Decorativo', code: 'DC' }
  ],
  texture: ['Liso', 'Sedoso', 'Rugoso', 'Arenoso', 'Moteado', 'Craquelado', 'Lava / volcánico', 'Piel de naranja', 'Escurrido controlado'],
  application: ['Inmersión', 'Vertido', 'Pincel', 'Aerógrafo', 'Pulverizado', 'Capa única', 'Multicapa'],
  family: ['Borosilicato', 'Feldespático', 'Litio', 'Zinc', 'Magnesio', 'Cenizas', 'Alta alúmina', 'Baja expansión']
};

const RAW_MATERIALS = [
  'Sílice', 'Caolín EPK', 'Caolín Grolleg', 'Caolín calcinado', 'Arcilla de bola',
  'Arcilla inglesa', 'Bentonita', 'Feldespato potásico', 'Feldespato sódico',
  'Nefelina sienita', 'Carbonato cálcico', 'Dolomita', 'Talco', 'Wollastonita',
  'Carbonato de magnesio', 'Carbonato de bario', 'Carbonato de estroncio',
  'Carbonato de litio', 'Espodumena', 'Petalita', 'Borato de calcio', 'Colemanita',
  'Ulexita', 'Frita 3110', 'Frita 3134', 'Frita CQ003', 'Frita 3195', 'Frita 3124',
  'Frita 3249', 'Frita 3269', 'Óxido de zinc', 'Alúmina hidratada', 'Óxido de estaño',
  'Zircon', 'Óxido de zirconio', 'Dióxido de titanio', 'Rutilo', 'Ceniza de hueso',
  'Fosfato tricálcico', 'Óxido de hierro', 'Óxido rojo', 'Óxido negro', 'Óxido de cobre',
  'Carbonato de cobre', 'Óxido de cobalto', 'Carbonato de cobalto', 'Óxido de manganeso',
  'Dióxido de manganeso', 'Óxido de níquel', 'Óxido de cromo', 'Óxido de vanadio',
  'Ilmenita', 'Carbonato de manganeso', 'Carbonato de níquel', 'Carbonato de hierro',
  'Nitrato de cobalto', 'Nitrato de cobre', 'Silicato de sodio', 'Epsom (sulfato de magnesio)',
  'Chamota fina', 'Arena silícea fina', 'Chamota molida', 'Chamota refractaria fina',
  'Ceniza vegetal tamizada', 'Ceniza de madera', 'Fluorita', 'Bórax', 'Ácido bórico',
  'Sulfato de bario', 'Óxido de molibdeno', 'Óxido de titanio anatasa', 'Carburo de silicio'
];

const GLAZY_DATA_BASE_URLS = [
  'https://cdn.jsdelivr.net/gh/derekphilipau/glazy-data@master',
  'https://raw.githubusercontent.com/derekphilipau/glazy-data/master'
];
const FALLBACK_GLAZY_DATA_FILE = 'glazy_20260531.yaml.gz';
const GLAZY_CLOUD_URL = 'https://ddms6z64wp3a6.cloudfront.net';

interface GlazyRecipeImport {
  id: string;
  name: string;
  state?: string;
  cone?: string;
  surface?: string;
  transparency?: string;
  atmospheres: string[];
  country?: string;
  subtype?: string;
  description?: string;
  mainImage?: string;
  gallery?: string[];
  base: RecipeItem[];
  additional: RecipeItem[];
  totalBase: number;
}

const decodeYamlValue = (value: string) => value
  .trim()
  .replace(/^'|'$/g, '')
  .replace(/^"|"$/g, '')
  .replace(/''/g, "'");

const getYamlField = (block: string, field: string) => {
  const match = block.match(new RegExp(`\\n\\s{2}${field}:\\s*(.+)`));
  return match ? decodeYamlValue(match[1]) : undefined;
};

const getIndentedYamlField = (block: string, field: string) => {
  const match = block.match(new RegExp(`\\n\\s+${field}:\\s*(.+)`));
  return match ? decodeYamlValue(match[1]) : undefined;
};

const extractGlazyRecipeId = (url: string) => {
  const match = url.match(/(?:recipes\/|^)(\d{3,})(?:\D|$)/);
  return match?.[1];
};

const looksLikeSpreadsheetSource = (value: string) => {
  return /docs\.google\.com\/spreadsheets|\.xlsx(?:\?|#|$)|\.xls(?:\?|#|$)|\.csv(?:\?|#|$)|\.tsv(?:\?|#|$)/i.test(value);
};

const getGlazyImageUrl = (materialId: number | string, filename?: string, size = 'l') => {
  if (!filename) return '';
  const id = `${materialId}`;
  const folder = id.slice(-2);
  return `${GLAZY_CLOUD_URL}/uploads/recipes/${folder}/${size}_${filename}`;
};

const mapGlazyStatus = (state?: string): GlazeStatus => {
  const normalized = state?.toLowerCase() || '';
  if (normalized.includes('production')) return 'published';
  if (normalized.includes('testing')) return 'pending';
  if (normalized.includes('discontinued')) return 'archived';
  return 'draft';
};

const mapGlazySurface = (surface?: string) => {
  const normalized = surface?.toLowerCase() || '';
  if (normalized.includes('semi') && (normalized.includes('gloss') || normalized.includes('bright'))) return 'Semi-brillante';
  if (normalized.includes('gloss') || normalized.includes('bright')) return 'Brillante';
  if (normalized.includes('satin')) return 'Satinado';
  if (normalized.includes('matte') || normalized.includes('matt')) return 'Mate';
  if (normalized.includes('opaque')) return 'Opaco';
  return 'Brillante';
};

const inferGlazyColor = (recipe: Pick<GlazyRecipeImport, 'name' | 'subtype' | 'description'>) => {
  const text = `${recipe.name} ${recipe.subtype || ''} ${recipe.description || ''}`.toLowerCase();
  if (text.includes('blue') || text.includes('cobalt')) return 'Azul';
  if (text.includes('green') || text.includes('celadon') || text.includes('copper')) return 'Verde';
  if (text.includes('purple') || text.includes('eggplant') || text.includes('manganese')) return 'Púrpura';
  if (text.includes('red')) return 'Rojo';
  if (text.includes('yellow')) return 'Amarillo';
  if (text.includes('orange')) return 'Naranja';
  if (text.includes('black')) return 'Negro';
  if (text.includes('white')) return 'Blanco';
  if (text.includes('brown') || text.includes('iron')) return 'Marrón';
  if (text.includes('gray') || text.includes('grey')) return 'Gris';
  return 'Blanco';
};

const inferGlazyTexture = (recipe: Pick<GlazyRecipeImport, 'name' | 'subtype' | 'description'>) => {
  const text = `${recipe.name} ${recipe.subtype || ''} ${recipe.description || ''}`.toLowerCase();
  if (text.includes('crawl')) return 'Craquelado';
  if (text.includes('speck') || text.includes('crystal')) return 'Moteado';
  if (text.includes('lava') || text.includes('volcan')) return 'Lava / volcánico';
  if (text.includes('rough')) return 'Rugoso';
  return 'Liso';
};

const mapAtmosphere = (atmospheres: string[]) => {
  const first = atmospheres[0]?.toLowerCase() || '';
  if (first.includes('reduction')) return 'Reducción';
  if (first.includes('neutral')) return 'Neutra';
  if (first.includes('oxidation')) return 'Oxidación';
  return 'Oxidación';
};

const normalizeExcelHeader = (value: unknown) => {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[áàâä]/g, 'a')
    .replace(/[éèêë]/g, 'e')
    .replace(/[íìîï]/g, 'i')
    .replace(/[óòôö]/g, 'o')
    .replace(/[úùûü]/g, 'u')
    .replace(/ñ/g, 'n')
    .replace(/[°º]/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(' ')
    .filter(token => token !== 'c' && token !== 'grados' && token.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const HEADER_ALIASES: Record<string, string[]> = {
  name: ['nombre', 'nombre del esmalte', 'nombre esmalte', 'esmalte', 'nombre de la ficha', 'ficha'],
  code: ['n', 'numero', 'numero de ficha', 'n de ficha', 'n ficha', 'codigo', 'codigo de ficha', 'codigo ficha', 'id', 'identificador'],
  finish: ['acabado', 'terminacion', 'superficie', 'brillo', 'acabado superficial'],
  color: ['color'],
  texture: ['textura'],
  usage: ['uso', 'usos', 'uso de la pieza', 'uso funcional', 'destino'],
  applicationMethod: ['tecnica', 'tecnica de aplicacion', 'aplicacion', 'metodo de aplicacion'],
  chemicalFamily: ['familia', 'familia quimica', 'base quimica'],
  observations: ['observaciones', 'notas', 'descripcion', 'descripcion del esmalte', 'comentarios', 'anotaciones'],
  temperature: ['temperatura', 't', 'temp', 'temperatura de coccion', 'temp coccion', 'temperatura de cocido', 'temp cocido'],
  cone: ['cono', 'cono orton'],
  clayBody: ['arcilla', 'pasta', 'cuerpo', 'cuerpo arcilloso', 'pasta arcillosa', 'tipo de arcilla', 'tipo de pasta', 'pasta ceramica'],
  firingType: ['tipo de coccion', 'coccion', 'tecnica de coccion', 'horno'],
  atmosphere: ['atmosfera'],
  total: ['total', 'peso total', 'total base', 'base total'],
  glazyUrl: ['url', 'link', 'url glazy', 'link glazy', 'fuente', 'fuente glazy']
};

const BASE_MATERIAL_WORDS = ['materia prima', 'materia', 'material', 'ingrediente', 'componente', 'base'];
const ADDITIONAL_MATERIAL_WORDS = ['aditivo', 'adicional', 'oxido', 'colorante', 'pigmento', 'tinte'];
const AMOUNT_WORDS = ['cantidad', 'cant', 'porcentaje', 'peso', 'gramos', 'gr'];


const classifyExcelHeader = (raw: unknown): TableColumn | null => {
  const rawText = String(raw ?? '').trim();

  const percentMatch = rawText.match(/^%\s*(\d{1,2})$/);
  if (percentMatch) {
    return { index: 0, kind: 'amount', sub: 'base', num: parseInt(percentMatch[1], 10) };
  }

  const header = normalizeExcelHeader(raw);
  if (!header) return null;

  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(header)) {
      return { index: 0, kind: 'text', sub: field };
    }
  }

  const numbered = header.match(/^(.+?)\s+(\d{1,2})$/);
  const base = numbered ? numbered[1] : null;
  const num = numbered ? parseInt(numbered[2], 10) : null;

  const isAmount = (w: string) => AMOUNT_WORDS.some(word => w === word || w.includes(word));
  const isBaseMaterial = (w: string) => BASE_MATERIAL_WORDS.some(word => w.includes(word));
  const isAdditionalMaterial = (w: string) => ADDITIONAL_MATERIAL_WORDS.some(word => w.includes(word));

  if (numbered && num) {
    if (isAmount(base || '')) return { index: 0, kind: 'amount', sub: 'base', num };
    if (isBaseMaterial(base || '')) return { index: 0, kind: 'material', sub: 'base', num };
    if (isAdditionalMaterial(base || '')) return { index: 0, kind: 'material', sub: 'additional', num };
    return null;
  }

  if (isAmount(header)) return { index: 0, kind: 'amount', sub: 'base', num: 1 };
  if (isBaseMaterial(header)) return { index: 0, kind: 'material', sub: 'base', num: 1 };
  if (isAdditionalMaterial(header)) return { index: 0, kind: 'material', sub: 'additional', num: 1 };

  if (header === 'materias' || header === 'receta' || header === 'materias primas' || header === 'formula') {
    return { index: 0, kind: 'packed', sub: 'base' };
  }
  if (header === 'aditivos' || header === 'oxidos' || header === 'adicionales') {
    return { index: 0, kind: 'packed', sub: 'additional' };
  }

  return null;
};

const splitListValue = (value: string) =>
  value
    .split(/[,;|/]+/)
    .map(item => item.trim())
    .filter(Boolean);

const mapTableValue = (field: string, raw: unknown): string => {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const normalized = normalizeExcelHeader(value);

  const matchFirst = (map: Array<[string[], string]>) => {
    return map.find(([keywords]) => keywords.some(keyword => normalized.includes(keyword)))?.[1] || value;
  };

  switch (field) {
    case 'color':
      return matchFirst([
        [['anaranjado', 'naranja'], 'Naranja'],
        [['terracota', 'tierra'], 'Tierra / terracota'],
        [['crema', 'beige', 'marfil'], 'Crema / beige'],
        [['purpura', 'lila', 'violeta'], 'Púrpura'],
        [['transparente'], 'Transparente'],
        [['marron', 'cafe', 'chocolate', 'hierro'], 'Marrón'],
        [['amarillo'], 'Amarillo'],
        [['cobalto', 'azul'], 'Azul'],
        [['blanco'], 'Blanco'],
        [['negro'], 'Negro'],
        [['verde'], 'Verde'],
        [['rojo'], 'Rojo'],
        [['gris'], 'Gris']
      ]);
    case 'finish':
      return matchFirst([
        [['semi brillante', 'semi'], 'Semi-brillante'],
        [['satin'], 'Satinado'],
        [['transluc'], 'Translúcido'],
        [['cristalin', 'cristal'], 'Cristalino'],
        [['motead', 'speck'], 'Moteado'],
        [['textur'], 'Texturizado'],
        [['reactiv'], 'Reactivo'],
        [['opac'], 'Opaco'],
        [['mate'], 'Mate'],
        [['brill', 'lustroso', 'gloss'], 'Brillante']
      ]);
    case 'texture':
      return matchFirst([
        [['piel de naranja'], 'Piel de naranja'],
        [['lava', 'volcan'], 'Lava / volcánico'],
        [['craquel'], 'Craquelado'],
        [['escurrido'], 'Escurrido controlado'],
        [['motead', 'speck', 'cristal'], 'Moteado'],
        [['sedoso'], 'Sedoso'],
        [['arenoso'], 'Arenoso'],
        [['rugoso', 'rustic'], 'Rugoso'],
        [['liso'], 'Liso']
      ]);
    case 'usage':
      if (['vajilla', 'aliment', 'food', 'cocina', 'comida'].some(kw => normalized.includes(kw))) {
        return 'Apto para vajilla / food safe';
      }
      if (normalized.includes('decor')) return 'Decorativo';
      return value;
    case 'applicationMethod':
      return matchFirst([
        [['inmersion', 'inmersio'], 'Inmersión'],
        [['aerografo', 'airbrush'], 'Aerógrafo'],
        [['pulveriz', 'spray'], 'Pulverizado'],
        [['capa unica', 'una capa'], 'Capa única'],
        [['multicapa', 'multi'], 'Multicapa'],
        [['pincel'], 'Pincel'],
        [['vertid'], 'Vertido'],
        [['otro', 'otra'], 'Otro']
      ]);
    case 'atmosphere':
      if (normalized.includes('oxid')) return 'Oxidación';
      if (normalized.includes('reduct')) return 'Reducción';
      if (normalized.includes('neutral') || normalized.includes('neutra')) return 'Neutra';
      return ATMOSPHERE_OPTIONS.includes(value) ? value : 'Otra';
    case 'chemicalFamily':
      return matchFirst([
        [['borosilic'], 'Borosilicato'],
        [['feldespat'], 'Feldespático'],
        [['ceniz'], 'Cenizas'],
        [['alta alumina', 'alumina'], 'Alta alúmina'],
        [['baja expansion'], 'Baja expansión'],
        [['magnesio'], 'Magnesio'],
        [['zinc'], 'Zinc'],
        [['litio', 'espodumena', 'petalita'], 'Litio']
      ]);
    default:
      return value;
  }
};

const buildGlazeFromTableRow = (row: unknown[], columns: TableColumn[], sheetName: string): Partial<Glaze> | null => {
  const getText = (fields: string[]): string => {
    const col = columns.find(c => c.kind === 'text' && fields.includes(c.sub));
    return col ? String(row[col.index] ?? '').trim() : '';
  };

  const name = getText(['name']);
  if (!name) return null;
  if (/^(total|subtotal|suma|resumen)\b/i.test(name.trim())) return null;

  const { base, additional } = extractRecipeItemsShared(row, columns);

  const totalCol = columns.find(c => c.kind === 'text' && c.sub === 'total');
  const totalBase = totalCol
    ? parseExcelAmount(row[totalCol.index])
    : base.reduce((acc, item) => acc + (Number(item.amount) || 0), 0);

  const temperature = getText(['temperature']);
  const cone = getText(['cone']);

  return {
    name,
    code: getText(['code']) || '',
    finish: mapTableValue('finish', getText(['finish'])),
    color: mapTableValue('color', getText(['color'])),
    texture: mapTableValue('texture', getText(['texture'])),
    usage: splitListValue(getText(['usage'])).map(value => mapTableValue('usage', value)).filter(Boolean),
    applicationMethod: splitListValue(getText(['applicationMethod'])).map(value => mapTableValue('applicationMethod', value)).filter(Boolean),
    chemicalFamily: mapTableValue('chemicalFamily', getText(['chemicalFamily'])) || 'Borosilicato',
    temperature: temperature || (cone ? `Cono Orton ${cone}` : ''),
    clayBody: getText(['clayBody']) || 'Gres / Porcelana',
    firingType: getText(['firingType']),
    atmosphere: mapTableValue('atmosphere', getText(['atmosphere'])) || '',
    observations: [getText(['observations']), `Importada desde tabla Excel (hoja: ${sheetName})`].filter(Boolean).join('\n'),
    recipe: { base, additional, totalBase },
    status: 'draft',
    techSpecs: cone ? { cone } : undefined
  };
};

const parseWorkbookTables = (workbook: XLSX.WorkBook): { rows: Array<{ sheet: string; glaze: Partial<Glaze> }>; diagnostics: string[] } => {
  const rows: Array<{ sheet: string; glaze: Partial<Glaze> }> = [];
  const diagnostics: string[] = [];

  const CORE_TEXT_SUBS = new Set(['name', 'code']);

  workbook.SheetNames.forEach(sheetName => {
    const sheet = workbook.Sheets[sheetName];
    const rowsData = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, blankrows: true });

    const hasAnyData = rowsData.some(row => (row || []).some(cell => cell !== null && cell !== undefined && String(cell).trim() !== ''));
    if (!hasAnyData) return;

    let headerIndex = -1;
    let columns: TableColumn[] = [];
    let fallback: { index: number; columns: TableColumn[] } | null = null;

    for (let r = 0; r < rowsData.length; r += 1) {
      const row = rowsData[r] || [];
      const classified = row
        .map((cell, index) => {
          const col = classifyExcelHeader(cell);
          return col ? { ...col, index } : null;
        })
        .filter((col): col is TableColumn => col !== null);

      if (classified.length >= 2) {
        headerIndex = r;
        columns = classified;
        break;
      }
      if (classified.length === 1 && (CORE_TEXT_SUBS.has(classified[0].sub) || classified[0].kind === 'material')) {
        fallback = { index: r, columns: classified };
      }
    }

    if (headerIndex < 0 && fallback) {
      const hasDataBelow = rowsData
        .slice(fallback.index + 1)
        .some(row => (row || []).some(cell => cell !== null && cell !== undefined && String(cell).trim() !== ''));
      if (hasDataBelow) {
        headerIndex = fallback.index;
        columns = fallback.columns;
      }
    }

    if (headerIndex < 0) {
      diagnostics.push(`Hoja '${sheetName}': no detecté un encabezado de tabla.`);
      return;
    }

    const recognizedHeaders = columns
      .map(col => String(rowsData[headerIndex][col.index] ?? '').trim())
      .filter(Boolean);

    // Hoja sin columna de nombre: es la receta de una sola ficha, no un
    // catálogo. Cada fila es un material, así que se importa una ficha llamada
    // como la hoja en lugar de una ficha por fila (que saldrían sin nombre).
    if (!hasNameColumn(columns) && hasMaterialColumn(columns)) {
      const recipeGlaze = buildGlazeFromRecipeSheet(rowsData, headerIndex, columns, sheetName);
      if (recipeGlaze) {
        const materialCount = (recipeGlaze.recipe?.base?.length || 0) + (recipeGlaze.recipe?.additional?.length || 0);
        rows.push({ sheet: sheetName, glaze: recipeGlaze });
        diagnostics.push(
          `Hoja '${sheetName}': sin columna de nombre, se importa como la ficha '${sheetName}' con ${materialCount} materiales.`,
        );
      } else {
        diagnostics.push(
          `Hoja '${sheetName}': no tiene columna de nombre ni materiales con cantidad, no se pudo importar.`,
        );
      }
      return;
    }

    let rowCount = 0;
    for (let r = headerIndex + 1; r < rowsData.length; r += 1) {
      const row = rowsData[r] || [];
      if (!row.some(cell => cell !== null && cell !== undefined && String(cell).trim() !== '')) continue;
      rowCount += 1;
      const glaze = buildGlazeFromTableRow(row, columns, sheetName);
      if (glaze) rows.push({ sheet: sheetName, glaze });
    }

    diagnostics.push(
      `Hoja '${sheetName}': tabla detectada (${recognizedHeaders.length} columnas: ${recognizedHeaders.join(', ') || 'sin nombres'}; ${rowCount} filas de datos).`
    );
  });

  return { rows, diagnostics };
};

const parseYamlList = (value?: string) => {
  if (!value) return [];
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(item => decodeYamlValue(item))
    .filter(Boolean);
};

const parseGlazyRecipeBlock = (block: string, id: string): GlazyRecipeImport => {
  const name = getYamlField(block, 'Name') || `Glazy ${id}`;
  const recipe: GlazyRecipeImport = {
    id,
    name,
    state: getYamlField(block, 'State'),
    cone: getYamlField(block, 'Cone'),
    surface: getYamlField(block, 'Surface'),
    transparency: getYamlField(block, 'Transparency'),
    atmospheres: parseYamlList(getYamlField(block, 'Atmospheres')),
    country: getYamlField(block, 'Country'),
    subtype: getYamlField(block, 'Subtype'),
    description: getYamlField(block, 'Description'),
    base: [],
    additional: [],
    totalBase: 0
  };

  const ingredientMatches = block.matchAll(/\n\s{4}-\n([\s\S]*?)(?=\n\s{4}-\n|\n\s{2}[A-Z][^:\n]+:|$)/g);
  for (const ingredientMatch of ingredientMatches) {
    const ingredient = ingredientMatch[1];
    const material = getIndentedYamlField(`\n${ingredient}`, 'Name');
    const amount = Number(getIndentedYamlField(`\n${ingredient}`, 'Percentage'));
    const isAdditional = /\n\s+Additional:\s+true/.test(ingredient);

    if (material && Number.isFinite(amount)) {
      const item = { material, amount };
      if (isAdditional) {
        recipe.additional.push(item);
      } else {
        recipe.base.push(item);
      }
    }
  }

  recipe.totalBase = recipe.base.reduce((acc, item) => acc + item.amount, 0);
  return recipe;
};

// El volcado público pesa ~8 MB comprimido. Se descarga y descomprime una
// sola vez por sesión: antes se repetía por cada URL de un Excel, lo que hacía
// eterna la carga por lotes. Si falla, se olvida para poder reintentar.
let glazyPublicDataPromise: Promise<string> | null = null;

const loadGlazyPublicData = (): Promise<string> => {
  if (!glazyPublicDataPromise) {
    glazyPublicDataPromise = downloadGlazyPublicData().catch(error => {
      glazyPublicDataPromise = null;
      throw error;
    });
  }
  return glazyPublicDataPromise;
};

const downloadGlazyPublicData = async (): Promise<string> => {
  let latestFile = FALLBACK_GLAZY_DATA_FILE;
  for (const baseUrl of GLAZY_DATA_BASE_URLS) {
    try {
      const latestResponse = await fetch(`${baseUrl}/LATEST`, { cache: 'no-store' });
      if (latestResponse.ok) {
        latestFile = (await latestResponse.text()).trim() || FALLBACK_GLAZY_DATA_FILE;
        break;
      }
    } catch {
      latestFile = FALLBACK_GLAZY_DATA_FILE;
    }
  }

  let dataResponse: Response | null = null;
  for (const baseUrl of GLAZY_DATA_BASE_URLS) {
    try {
      const response = await fetch(`${baseUrl}/${latestFile}`, { cache: 'force-cache' });
      if (response.ok && response.body) {
        dataResponse = response;
        break;
      }
    } catch {
      dataResponse = null;
    }
  }

  if (!dataResponse?.body) {
    throw new Error('No se pudo descargar la base pública de recetas de Glazy. Revisa tu conexión o intenta de nuevo.');
  }

  const decompressedStream = dataResponse.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(decompressedStream).text();
};

const fetchGlazyRecipeFromPublicData = async (sourceUrl: string) => {
  const recipeId = extractGlazyRecipeId(sourceUrl);
  if (!recipeId) {
    throw new Error('Pega un enlace válido de Glazy, por ejemplo https://glazy.org/recipes/669259');
  }

  if (!('DecompressionStream' in window)) {
    throw new Error('Este navegador no permite descomprimir el archivo público de Glazy. Prueba desde Chrome actualizado.');
  }

  const yamlText = await loadGlazyPublicData();
  const recipePattern = new RegExp(`\\n-\\n\\s{2}ID:\\s*${recipeId}\\n[\\s\\S]*?(?=\\n-\\n\\s{2}ID:|$)`);
  const recipeBlock = yamlText.match(recipePattern)?.[0];

  if (!recipeBlock || !/\n\s{2}Type:\s*'?Recipe'?/.test(recipeBlock)) {
    throw new Error(`No encontré la receta ${recipeId} en el archivo público de Glazy.`);
  }

  const recipe = parseGlazyRecipeBlock(recipeBlock, recipeId);
  if (recipe.base.length === 0) {
    throw new Error(`Encontré la receta ${recipeId}, pero no pude leer sus ingredientes.`);
  }

  return recipe;
};

// Helper to remove accents for search
function normalizeString(str: string) {
  return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function AutocompleteInput({ value, onChange, placeholder, wrapperClassName, inputClassName }: { value: string, onChange: (val: string) => void, placeholder: string, wrapperClassName?: string, inputClassName?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredMaterials = value ? RAW_MATERIALS.filter(m => 
    normalizeString(m).toLowerCase().startsWith(normalizeString(value).toLowerCase())
  ) : [];

  return (
    <div className={`relative ${wrapperClassName || ''}`} ref={wrapperRef}>
      <input
        value={value}
        onChange={e => {
          onChange(e.target.value);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        className={inputClassName}
        placeholder={placeholder}
      />
      {isOpen && value && filteredMaterials.length > 0 && (
        <ul className="absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-[#E6E6E6] bg-white p-1 shadow-lg">
          {filteredMaterials.map(m => (
            <li
              key={m}
              onClick={() => {
                onChange(m);
                setIsOpen(false);
              }}
              className="cursor-pointer rounded-lg px-3 py-2 text-left text-sm text-[#1A1A1A] hover:bg-[#F5F5F5]"
            >
              <span className="font-bold">{m.substring(0, value.length)}</span>
              <span>{m.substring(value.length)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function GlazeForm({ glazeId, initialCopyIndex = null, onCancel, onSuccess, onDelete, canDeleteGlaze = false }: GlazeFormProps) {
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkImportMessage, setBulkImportMessage] = useState('');
  const [dataNotice, setDataNotice] = useState<DataNotice | null>(null);
  const [activeCopyIndex, setActiveCopyIndex] = useState(-1);
  const [codeDuplicate, setCodeDuplicate] = useState(false);
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(false);
  const [calcMode, setCalcMode] = useState<'percent' | 'grams'>('grams');
  const [showRecalculo, setShowRecalculo] = useState(false);
  const [imageExtracting, setImageExtracting] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [imageError, setImageError] = useState('');
  const [imageMessage, setImageMessage] = useState('');
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [saveSaving, setSaveSaving] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [lastSaved, setLastSaved] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [conflict, setConflict] = useState<{ fields: string[]; remoteEditor: string } | null>(null);
  const [conflictSaving, setConflictSaving] = useState(false);
  // Se guarda el identificador de la ficha y la acción pendiente para poder
  // repetir el guardado con `force` cuando el usuario elige sobrescribir.
  const pendingConflictRef = useRef<{ kind: 'content' | 'copies'; forcedStatus?: GlazeStatus; copies?: Glaze['copies'] } | null>(null);
  const baselineRef = useRef('');
  const savedGlazeIdRef = useRef<string | null>(null);
  const effectiveId = glazeId || savedGlazeIdRef.current;

  const [formData, setFormData] = useState<Partial<Glaze>>({
    name: '',
    code: '',
    mainImage: '',
    gallery: [],
    finish: 'Brillante',
    color: 'Blanco',
    texture: 'Liso',
    usage: ['Apto para vajilla / food safe'],
    applicationMethod: [],
    chemicalFamily: 'Borosilicato',
    observations: '',
    status: 'draft',
    recipe: {
      base: [{ material: '', amount: 0 }, { material: '', amount: 0 }, { material: '', amount: 0 }, { material: '', amount: 0 }],
      additional: [{ material: '', amount: 0 }, { material: '', amount: 0 }, { material: '', amount: 0 }, { material: '', amount: 0 }],
      totalBase: 100
    }
  });
  const [originalData, setOriginalData] = useState<Glaze | null>(null);

  const [variant, setVariant] = useState('');
  const [nextNumber, setNextNumber] = useState('001');

  useEffect(() => {
    if (glazeId) return;
    let active = true;
    glazeRepo.nextCodeNumber()
      .then(code => { if (active) setNextNumber(code); })
      .catch(() => { if (active) setNextNumber('001'); });
    return () => { active = false; };
  }, [glazeId]);

  useEffect(() => {
    const colorCode = CATEGORIES.color.find(c => c.label === formData.color)?.code || '';
    const finishCode = CATEGORIES.finish.find(f => f.label === formData.finish)?.code || '';
    const usageCode = formData.usage && formData.usage.length > 0 
      ? CATEGORIES.usage.find(u => u.label === formData.usage![0])?.code || ''
      : '';
    
    let generatedCode = `${colorCode}-${finishCode}-${usageCode}-${nextNumber}`;
    if (variant) {
      generatedCode += `-${variant.toUpperCase()}`;
    }
    
    if (formData.code !== generatedCode && !codeManuallyEdited) {
      setFormData(prev => ({ ...prev, code: generatedCode }));
    }
  }, [formData.color, formData.finish, formData.usage, nextNumber, variant]);

  useEffect(() => {
    if (!formData.code || formData.code.length < 5) {
      setCodeDuplicate(false);
      return;
    }
    let active = true;
    const checkDuplicate = async () => {
      try {
        const isDuplicate = await glazeRepo.isCodeTaken(formData.code, glazeId);
        if (active) setCodeDuplicate(isDuplicate);
      } catch {
        if (active) setCodeDuplicate(false);
      }
    };
    const timer = setTimeout(checkDuplicate, 500);
    return () => { active = false; clearTimeout(timer); };
  }, [formData.code, glazeId]);

  useEffect(() => {
    if (!glazeId) return;
    let active = true;
    const fetchGlaze = async () => {
      setLoading(true);
      try {
        const data = await glazeRepo.get(glazeId);
        if (!data) {
          setLoadError('No se ha encontrado la ficha. Puede que se haya eliminado.');
          setLoading(false);
          return;
        }
        if (!active) return;
        setLoadError('');
        setOriginalData(data);
        const copyIndex = initialCopyIndex ?? -1;
        const copy = copyIndex >= 0 ? data.copies?.[copyIndex] : null;
        if (copy) {
          setFormData({ ...copy, copies: data.copies || [] });
          baselineRef.current = JSON.stringify(sanitizeForFirestore({ ...copy, copies: data.copies || [] }));
          setActiveCopyIndex(copyIndex);
        } else {
          setFormData(data);
          baselineRef.current = JSON.stringify(sanitizeForFirestore(data));
          setActiveCopyIndex(-1);
        }
        setDirty(false);

        const codeParts = (data.code || '').split('-');
        if (codeParts.length >= 4) {
          setNextNumber(codeParts[3]);
          if (codeParts.length === 5) setVariant(codeParts[4]);
        }
      } catch (error) {
        if (!active) return;
        setLoadError(error instanceof Error ? error.message : 'No se pudo cargar la ficha.');
      } finally {
        if (active) setLoading(false);
      }
    };
    fetchGlaze();
    return () => { active = false; };
  }, [glazeId, initialCopyIndex]);

  // Detecta cambios sin guardar comparando el estado actual con la última
  // versión guardada (baseline). Para fichas existentes se omite mientras el
  // baseline aún no se ha establecido (carga inicial).
  useEffect(() => {
    if (glazeId && baselineRef.current === '') return;
    const serialized = JSON.stringify(sanitizeForFirestore(formData));
    setDirty(serialized !== baselineRef.current);
  }, [formData, glazeId]);

  const syncRecipeTotals = (recipe: NonNullable<typeof formData.recipe>) => {
    recipe.totalBase = recipe.base.reduce((acc, item) => acc + (Number(item.amount) || 0), 0);
    return recipe;
  };

  const handleRecipeChange = (type: 'base' | 'additional', index: number, field: keyof RecipeItem, value: string | number) => {
    const newRecipe = { ...formData.recipe! };
    const items = [...newRecipe[type]];
    items[index] = { ...items[index], [field]: value } as RecipeItem;
    newRecipe[type] = items;
    setFormData({ ...formData, recipe: syncRecipeTotals(newRecipe) });
  };

  const addRecipeRow = (type: 'base' | 'additional') => {
    const newRecipe = { ...formData.recipe! };
    newRecipe[type] = [...newRecipe[type], { material: '', amount: 0 }];
    setFormData({ ...formData, recipe: syncRecipeTotals(newRecipe) });
  };

  const removeRecipeRow = (type: 'base' | 'additional', index: number) => {
    const newRecipe = { ...formData.recipe! };
    newRecipe[type] = newRecipe[type].filter((_, i) => i !== index);
    setFormData({ ...formData, recipe: syncRecipeTotals(newRecipe) });
  };

  const calculateTotals = () => {
    const baseTotal = formData.recipe?.base.reduce((acc, item) => acc + (Number(item.amount) || 0), 0) || 0;
    const additionalTotal = formData.recipe?.additional.reduce((acc, item) => acc + (Number(item.amount) || 0), 0) || 0;
    return { baseTotal, additionalTotal };
  };

  const { baseTotal } = calculateTotals();

  const buildGlazeFromImportedRecipe = (importedRecipe: GlazyRecipeImport, originalUrl: string): Partial<Glaze> => {
    const notes = [
      `Fórmula fuente cargada desde Glazy: ${originalUrl}`,
      `ID Glazy: ${importedRecipe.id}`,
      importedRecipe.surface ? `Superficie: ${importedRecipe.surface}` : '',
      importedRecipe.transparency ? `Transparencia: ${importedRecipe.transparency}` : '',
      importedRecipe.country ? `País de referencia: ${importedRecipe.country}` : '',
      importedRecipe.subtype ? `Tipo: ${importedRecipe.subtype}` : '',
      importedRecipe.description ? `Descripción: ${importedRecipe.description}` : ''
    ].filter(Boolean);

    return {
      name: importedRecipe.name,
      code: `GLAZY-${importedRecipe.id}`,
      finish: mapGlazySurface(importedRecipe.surface),
      color: inferGlazyColor(importedRecipe),
      texture: inferGlazyTexture(importedRecipe),
      usage: ['Decorativo'],
      applicationMethod: [],
      chemicalFamily: 'Borosilicato',
      status: 'draft',
      temperature: importedRecipe.cone ? `Cono Orton ${importedRecipe.cone}` : '',
      atmosphere: mapAtmosphere(importedRecipe.atmospheres),
      clayBody: 'Gres / Porcelana',
      firingType: '',
      mainImage: importedRecipe.mainImage || '',
      gallery: importedRecipe.gallery || [],
      observations: notes.join('\n'),
      recipe: {
        base: importedRecipe.base,
        additional: importedRecipe.additional,
        totalBase: importedRecipe.totalBase || 100
      }
    };
  };

  const getStoredCopies = () => originalData?.copies || formData.copies || [];

  const getFreshOriginalData = (id: string) => glazeRepo.getWithCopies(id);

  const selectOriginal = () => {
    if (originalData) {
      setFormData(originalData);
    }
    setActiveCopyIndex(-1);
  };

  const selectCopy = (index: number) => {
    const copy = getStoredCopies()[index];
    if (!copy) return;
    setFormData({ ...copy, copies: getStoredCopies() });
    setActiveCopyIndex(index);
  };

  const buildCopyFromActiveForm = (copyNumber: number, existingCopy?: GlazeCopy, recalcNameCode?: boolean, forcedStatus?: GlazeStatus): GlazeCopy => {
    const now = new Date();
    const recipe = formData.recipe
      ? syncRecipeTotals({
          ...formData.recipe,
          base: formData.recipe.base.map(item => ({ ...item })),
          additional: formData.recipe.additional.map(item => ({ ...item })),
        })
      : {
          base: [],
          additional: [],
          totalBase: 0
        };
    // Nombre y código "recalculados": al crear una copia nueva (duplicar) siempre
    // se genera un identificador propio para distinguirla en el listado. Al guardar
    // una copia existente se conserva lo que el usuario haya editado.
    const sourceName = recalcNameCode
      ? `${(formData.name || 'Ficha').trim()} - Copia ${copyNumber}`
      : activeCopyIndex >= 0
        ? (formData.name || `Copia ${copyNumber}`)
        : `${formData.name} - Copia ${copyNumber}`;
    const sourceCode = recalcNameCode
      ? `${formData.code || 'FICHA'}-C${copyNumber}`
      : activeCopyIndex >= 0
        ? (existingCopy?.code || formData.code || 'FICHA')
        : `${formData.code || 'FICHA'}-C${copyNumber}`;
    const internalCopy: GlazeCopy = {
      copyId: existingCopy?.copyId || crypto.randomUUID(),
      sourceCode: existingCopy?.sourceCode || originalData?.code || formData.code || '',
      name: sourceName,
      code: sourceCode,
      mainImage: formData.mainImage || '',
      gallery: [...(formData.gallery || [])],
      finish: formData.finish || '',
      color: formData.color || '',
      texture: formData.texture || '',
      usage: [...(formData.usage || [])],
      applicationMethod: [...(formData.applicationMethod || [])],
      chemicalFamily: formData.chemicalFamily || '',
      observations: formData.observations || '',
      recipe,
      temperature: formData.temperature || '',
      clayBody: formData.clayBody || '',
      firingType: formData.firingType || '',
      atmosphere: formData.atmosphere || '',
      status: forcedStatus ?? formData.status ?? 'draft',
      authorId: formData.authorId || auth.currentUser?.uid || '',
      authorName: formData.authorName || auth.currentUser?.displayName || 'Anónimo',
      isValidated: (forcedStatus ?? formData.status) === 'validated' || (forcedStatus ?? formData.status) === 'published',
      // Las copias viven dentro de un array, donde Firestore no admite
      // serverTimestamp(): se usa una fecha real (reparando mapas antiguos).
      createdAt: toMillis(existingCopy?.createdAt) ? new Date(toMillis(existingCopy?.createdAt)) : now,
      updatedAt: now,
    };

    if (formData.inventoryLevel !== undefined) {
      internalCopy.inventoryLevel = formData.inventoryLevel;
    }

    // Módulos técnicos ampliados (se conservan tal cual del formulario).
    internalCopy.techSpecs = formData.techSpecs;
    internalCopy.preparation = formData.preparation;
    internalCopy.firingCurve = formData.firingCurve;
    internalCopy.analysis = formData.analysis;
    internalCopy.application = formData.application;
    internalCopy.safety = formData.safety;

    return internalCopy;
  };

  const loadSourceFormula = async () => {
    setSourceLoading(true);
    setSourceError('');
    setDataNotice(null);

    try {
      if (looksLikeSpreadsheetSource(sourceUrl)) {
        throw new Error('Ese enlace parece ser de Excel o Google Sheets. Para cargar varias URLs usa el botón "Subir archivo Excel con URLs" de abajo.');
      }

      // La API pública de Glazy (api.glazy.org) ya no existe: responde 404
      // a todo. Se lee directamente el volcado público de recetas.
      const importedRecipe = await fetchGlazyRecipeFromPublicData(sourceUrl);

      const importedGlaze = buildGlazeFromImportedRecipe(importedRecipe, sourceUrl);

      // La carga de Glazy reemplaza el contenido del formulario. Si ya había
      // algo escrito, conviene decirlo en el aviso: si no, el usuario cree
      // que esos datos se han añadido a los suyos.
      const hadContent = Boolean(formData.name?.trim())
        || Boolean(formData.recipe?.base.some(item => item.material?.trim()));

      setCodeManuallyEdited(true);
      setCalcMode('grams');
      setFormData({
        ...formData,
        ...importedGlaze,
        status: mapGlazyStatus(importedRecipe.state),
        clayBody: formData.clayBody || importedGlaze.clayBody
      });

      const baseCount = importedRecipe.base.filter(item => item.material?.trim()).length;
      const extraCount = importedRecipe.additional.filter(item => item.material?.trim()).length;
      const extraText = extraCount > 0 ? ` y ${extraCount} extra${extraCount > 1 ? 's' : ''}` : '';
      setDataNotice({
        tone: 'success',
        title: `Datos cargados desde Glazy${importedRecipe.name ? `: ${importedRecipe.name}` : ''}`,
        detail: [
          `Se han rellenado ${baseCount} material${baseCount === 1 ? '' : 'es'} de base${extraText}.`,
          hadContent ? 'Se han sustituido los datos que ya tenías en el formulario.' : '',
          'Pulsa "Guardar Ficha" para conservarlo.',
        ].filter(Boolean).join(' '),
      });
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : 'No pude cargar esa fórmula fuente.');
    } finally {
      setSourceLoading(false);
    }
  };

  const extractGlazyUrlsFromWorkbook = (workbook: XLSX.WorkBook) => {
    const urls = new Set<string>();
    const urlPattern = /(?:https?:\/\/)?(?:www\.)?glazy\.org\/(?:recipes|materials)\/(\d+)/gi;
    const recipeIdPattern = /^\s*(\d{5,9})\s*$/;

    const collectUrl = (value: unknown) => {
      if (value === null || value === undefined) return;
      const text = String(value).trim();
      if (!text) return;

      let match: RegExpExecArray | null;
      urlPattern.lastIndex = 0;
      while ((match = urlPattern.exec(text)) !== null) {
        urls.add(`https://glazy.org/recipes/${match[1]}`);
      }

      const recipeId = text.match(recipeIdPattern)?.[1];
      if (recipeId) {
        urls.add(`https://glazy.org/recipes/${recipeId}`);
      }
    };

    workbook.SheetNames.forEach((sheetName) => {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
        header: 1,
        raw: false,
        blankrows: false
      });

      rows.flat().forEach((value) => {
        collectUrl(value);
      });

      const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1:A1');
      for (let row = range.s.r; row <= range.e.r; row += 1) {
        for (let col = range.s.c; col <= range.e.c; col += 1) {
          const cell = sheet[XLSX.utils.encode_cell({ r: row, c: col })];
          if (!cell) continue;
          collectUrl(cell?.v);
          collectUrl(cell?.w);
          collectUrl(cell?.f);
          collectUrl(cell?.h);
          collectUrl(cell?.r);
          collectUrl(cell?.l?.Target);
          collectUrl(cell?.l?.Tooltip);
          Object.values(cell || {}).forEach(collectUrl);
        }
      }
    });

    return Array.from(urls);
  };

  /**
   * Vuelca una ficha importada en el formulario sin guardarla.
   *
   * Se descartan los campos que pertenecen al documento y no a la ficha nueva
   * (id, código, autor, fechas), y las observaciones se añaden a las que ya
   * hubiera en lugar de sustituirlas, para no perder lo que estuviera escrito.
   */
  const applyImportedGlazeToForm = (imported: Partial<Glaze>) => {
    const {
      id: _id,
      code: _code,
      status: _status,
      copies: _copies,
      authorId: _authorId,
      authorName: _authorName,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      observations: importedObservations,
      ...fields
    } = imported as Record<string, unknown> & { observations?: string };

    void _id; void _code; void _status; void _copies;
    void _authorId; void _authorName; void _createdAt; void _updatedAt;

    setFormData(prev => ({
      ...prev,
      ...fields,
      observations: [prev.observations, importedObservations].filter(Boolean).join('\n'),
    } as Glaze));

    // La ficha sigue sin guardar a propósito: la carga no decide el guardado.
    setActiveCopyIndex(-1);
    setDirty(true);
  };

  const handleBulkSourceImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file) return;

    setBulkImporting(true);
    setBulkImportMessage('Leyendo Excel...');
    setSourceError('');

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const urls = extractGlazyUrlsFromWorkbook(workbook);
      const { rows: tables, diagnostics } = parseWorkbookTables(workbook);

      const total = urls.length + tables.length;
      if (total === 0) {
        setBulkImportMessage('');
        setSourceError(`No leí fichas de ese archivo. ${diagnostics.join(' ')} Se aceptan dos formatos: URLs de Glazy, o una tabla con columna Nombre (una ficha por fila, con Materia 1 / Cantidad 1). Si tu hoja solo tiene Material y Cantidad, cada hoja se importa como una ficha con el nombre de la hoja.`);
        return;
      }

      let created = 0;
      const failed: string[] = [];

      let progress = 0;
      const advance = async () => {
        progress += 1;
        setBulkImportMessage(`Importando ${progress} de ${total}...`);
      };

      // Primero se resuelven todas las fichas del archivo, sin escribir nada.
      // Solo se decide después si caben en la ficha abierta o hay que crearlas.
      const resolved: Array<{ label: string; glaze: Partial<Glaze> }> = [];

      for (const url of urls) {
        await advance();
        try {
          const importedRecipe = await fetchGlazyRecipeFromPublicData(url);
          resolved.push({ label: url, glaze: buildGlazeFromImportedRecipe(importedRecipe, url) });
        } catch {
          failed.push(url);
        }
      }

      for (const { sheet, glaze: rowGlaze } of tables) {
        await advance();
        resolved.push({ label: rowGlaze.name || `fila de ${sheet}`, glaze: rowGlaze });
      }

      if (resolved.length === 0) {
        setBulkImportMessage('');
        setDataNotice(null);
        setSourceError(`No leí fichas de ese archivo. ${diagnostics.join(' ')} Se aceptan dos formatos: URLs de Glazy, o una tabla con columna Nombre (una ficha por fila, con Materia 1 / Cantidad 1). Si tu hoja solo tiene Material y Cantidad, cada hoja se importa como una ficha con el nombre de la hoja.`);
        return;
      }

      // Una sola ficha se carga en el formulario y NO se guarda. Es una
      // carga, no un guardado: el usuario revisa y decide con el botón
      // Guardar. Antes se creaba un borrador en el repositorio sin pedirlo.
      if (resolved.length === 1 && failed.length === 0) {
        // Si ya hay una ficha guardada y cambios sin guardar, cargar el
        // archivo encima los tiraría. Se pregunta antes de seguir.
        if (effectiveId && dirty) {
          const ok = window.confirm(
            'Esta ficha ya está guardada y tiene cambios sin guardar.\n\n' +
            'Si continúo, el contenido del archivo sustituye lo que has escrito. ' +
            'Si cancelas, no se carga nada.\n\n¿Continúo?',
          );
          if (!ok) {
            setBulkImportMessage('');
            setDataNotice(null);
            return;
          }
        }

        applyImportedGlazeToForm(resolved[0].glaze);
        setBulkImportMessage('');
        setSourceError('');
        setDataNotice({
          tone: 'success',
          title: 'Datos cargados en la ficha',
          detail: 'He puesto el contenido del archivo en esta ficha. Revísalo y pulsa Guardar cuando esté listo. No se ha guardado nada todavía.',
        });
        return;
      }

      for (const { label, glaze } of resolved) {
        try {
          const baseCode = glaze.code || glaze.name || `FICHA-${label}`;
          const code = await glazeRepo.nextAvailableCode(baseCode);

          await glazeRepo.create({ ...glaze, code, status: 'draft' });

          created += 1;
        } catch {
          failed.push(label);
        }
      }

      setBulkImportMessage('');
      setDataNotice(null);
      setSourceError('');
      setDataNotice({
        tone: failed.length > 0 ? 'info' : 'success',
        title: `Importación terminada: ${created} ${created === 1 ? 'ficha creada' : 'fichas creadas'}`,
        detail: failed.length > 0
          ? `${created} fichas se han guardado como borrador. ${failed.length} no se pudieron importar: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}.`
          : `El archivo traía ${created} fichas, así que se han creado como borradores en el repositorio. Con una sola ficha la cargo en el formulario sin guardar.`,
      });
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : 'No pude leer ese Excel.');
      setBulkImportMessage('');
      setDataNotice(null);
    } finally {
      setBulkImporting(false);
    }
  };

  const handleRecipeExtraction = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setImageError('Selecciona un archivo de imagen válido.');
      return;
    }

    setImageExtracting(true);
    setImageError('');
    setImageMessage('');

    try {
      const idToken = (await auth.currentUser?.getIdToken()) || '';
      const result = await extractRecipeFromImage(file, idToken);
      if (!result.ok || !result.data) {
        setImageError(result.error || 'No pude leer la fórmula de esa imagen.');
        return;
      }

      const built = extractionToRecipe(result.data);
      const usesPercent =
        result.data.base.some((line) => line.unit === '%') || result.data.additional.some((line) => line.unit === '%');

      setCalcMode(usesPercent ? 'percent' : 'grams');
      setFormData((prev) => ({
        ...prev,
        ...(result.data.name ? { name: result.data.name } : {}),
        recipe: built,
      }));
      setImageMessage(
        `Fórmula leída: ${built.base.length} materiales de base${built.additional.length ? ` y ${built.additional.length} extras` : ''}. Revisa y guarda la ficha.`,
      );
      setDataNotice({
        tone: 'success',
        title: 'Fórmula leída de la imagen',
        detail: `Se han rellenado ${built.base.length} material${built.base.length === 1 ? '' : 'es'} de base${built.additional.length ? ` y ${built.additional.length} extras` : ''}. Revisa que las cantidades sean correctas y pulsa "Guardar Ficha".`,
      });
    } catch (error) {
      setImageError(error instanceof Error ? error.message : 'Error inesperado al leer la imagen.');
    } finally {
      setImageExtracting(false);
    }
  };

  /**
   * Comprime la foto y la deja en el formulario. Lanza si algo falla para que
   * quien llama pueda avisar: si esta función fallara en silencio, el spinner
   * de "Subiendo..." se quedaría girando indefinidamente.
   */
  const storeCompressedImage = async (
    img: HTMLImageElement,
    targetIdx?: number,
  ): Promise<void> => {
    const canvas = document.createElement('canvas');
    const MAX_WIDTH = 800;
    const MAX_HEIGHT = 800;
    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;

    if (!sourceWidth || !sourceHeight) {
      throw new Error('La imagen no tiene tamaño válido.');
    }

    let width = sourceWidth;
    let height = sourceHeight;

    if (width > height) {
      if (width > MAX_WIDTH) {
        height *= MAX_WIDTH / width;
        width = MAX_WIDTH;
      }
    } else if (height > MAX_HEIGHT) {
      width *= MAX_HEIGHT / height;
      height = MAX_HEIGHT;
    }

    canvas.width = Math.round(width);
    canvas.height = Math.round(height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no pudo procesar la imagen.');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // JPEG al 55% mantiene la foto entre 30 y 90 KB: por debajo del límite
    // de 1 MiB del documento incluso con la galería completa.
    const compressed = canvas.toDataURL('image/jpeg', 0.55);
    const blob = await (await fetch(compressed)).blob();

    if (blob.size > MAX_IMAGE_BYTES) {
      throw new Error('La foto sigue siendo demasiado grande aun después de comprimirla. Usa una imagen más pequeña.');
    }

    // Se intenta Storage; si el proyecto no lo tiene configurado se
    // conserva el data-URL para no perder la imagen.
    const uploaded = await uploadGlazeImage(
      blob,
      `glazes/${effectiveId ?? 'new'}/${crypto.randomUUID()}.jpg`,
    );
    // El proyecto no tiene Storage aprovisionado, así que la imagen se
    // incrusta en la ficha. El estado de la subida ya lo refleja el resumen de
    // espacio de `describeEmbeddedPhotos`, sin avisar de un fallo inexistente.
    const value = uploaded ?? compressed;

    setFormData(prev => {
      if (targetIdx === undefined) {
        return { ...prev, mainImage: value };
      }
      const newGallery = [...(prev.gallery || [])];
      if (!prev.mainImage && targetIdx === -1) {
        return { ...prev, mainImage: value };
      }
      if (!prev.mainImage && targetIdx >= 0) {
        newGallery.splice(targetIdx, 1);
        return { ...prev, mainImage: value, gallery: newGallery };
      }
      if (targetIdx === -1) {
        newGallery.push(value);
      } else {
        newGallery[targetIdx] = value;
      }
      if (newGallery.length < 8) {
        newGallery.push('');
      }
      return { ...prev, gallery: newGallery };
    });
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>, targetIdx?: number) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    // HEIC/HEIF es el formato por defecto de las fotos de iPhone y ningún
    // navegador lo convierte a algo que se pueda dibujar en un canvas. Sin
    // este aviso la imagen se quedaba "Subiendo..." para siempre.
    const isHeic = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']
      .includes(file.type.toLowerCase())
      || /\.hei[cf]$/i.test(file.name);
    if (isHeic) {
      setImageError('El formato HEIC/HEIF de iPhone no se puede subir. Convierte la foto a JPG y vuelve a intentarlo.');
      return;
    }

    // Algunos móviles entregan el archivo sin tipo, así que también se mira la
    // extensión antes de rechazar la imagen.
    const looksLikeImage = file.type.startsWith('image/')
      || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name);
    if (!looksLikeImage) {
      setImageError('Selecciona un archivo de imagen (JPG, PNG o WebP).');
      return;
    }

    setImageUploading(true);
    setImageError('');
    setImageMessage('');

    const fail = (message: string) => {
      setImageUploading(false);
      setImageError(message);
    };

    const reader = new FileReader();
    reader.onerror = () => fail('No pude leer el archivo. Puede que esté dañado o protegido.');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => fail(
        'El navegador no pudo abrir esta imagen. Si es una foto de iPhone, conviértela a JPG: las fotos en HEIC no se pueden subir.',
      );
      // El manejador se asigna antes que `src`: con una data URL la carga puede
      // ser inmediata y `onload` se perdería.
      img.onload = () => {
        storeCompressedImage(img, targetIdx)
          .catch(error => {
            setImageError(error instanceof Error ? error.message : 'No pude subir la foto.');
          })
          .finally(() => setImageUploading(false));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleDelete = async () => {
    if (!glazeId) return;
    if (activeCopyIndex >= 0 && originalData) {
      const confirmedCopy = window.confirm(`¿Quieres eliminar la Copia ${activeCopyIndex + 1}? La ficha original no se eliminará.`);
      if (!confirmedCopy) return;

      setDeleting(true);
      try {
        const nextCopies = [...(originalData.copies || [])];
        nextCopies.splice(activeCopyIndex, 1);

        await glazeRepo.removeCopies(glazeId, [activeCopyIndex]);

        const nextOriginalData = { ...originalData, copies: nextCopies };
        setOriginalData(nextOriginalData);
        setFormData(nextOriginalData);
        setActiveCopyIndex(-1);
      } catch (error) {
        alert(error instanceof Error ? error.message : 'No se pudo eliminar la copia.');
      } finally {
        setDeleting(false);
      }
      return;
    }

    const confirmed = window.confirm('¿Estás seguro de que quieres eliminar esta ficha? Esta acción no se puede deshacer.');
    if (!confirmed) return;

    setDeleting(true);
    try {
      await glazeRepo.remove(glazeId);
      onDelete(glazeId);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudo eliminar la ficha.');
    } finally {
      setDeleting(false);
    }
  };

  const handleDuplicate = async () => {
    if (!glazeId || !formData.name) return;

    setDuplicating(true);
    try {
      const freshOriginalData = (await getFreshOriginalData(glazeId)) || originalData;
      const currentCopies = freshOriginalData?.copies || [];
      if (currentCopies.length >= 3) {
        alert('Esta ficha ya tiene el máximo de 3 copias internas.');
        return;
      }

      const nextCopyNumber = currentCopies.length + 1;
      const internalCopy = {
        ...buildCopyFromActiveForm(nextCopyNumber, undefined, true),
        status: 'draft' as GlazeStatus,
        isValidated: false,
      };
      const nextCopies = [...currentCopies, internalCopy];
      // `saveCopies` es transaccional: si otra persona duplica a la vez, la
      // segunda escritura se reintenta sobre el estado nuevo en lugar de
      // dejar solo una de las dos copias.
      const afterSave = await glazeRepo.saveCopies(glazeId, nextCopies, freshOriginalData || originalData || {});
      setOriginalData(afterSave);
      setFormData({ ...internalCopy, copies: afterSave.copies || [] });
      setActiveCopyIndex(nextCopies.length - 1);
      baselineRef.current = JSON.stringify(sanitizeForFirestore({ ...internalCopy, copies: afterSave.copies || [] }));
      setDirty(false);
    } catch (error) {
      console.error('Error duplicando la ficha:', error);
      alert(error instanceof Error ? error.message : 'No se pudo duplicar la ficha.');
    } finally {
      setDuplicating(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent, forcedStatus?: GlazeStatus) => {
    e.preventDefault();
    if (codeDuplicate) return;
    if (!auth.currentUser) {
      alert('Debes iniciar sesión para guardar la ficha.');
      return;
    }
    setLoading(true);
    try {
      const recipe = formData.recipe
        ? syncRecipeTotals({
            ...formData.recipe,
            base: [...formData.recipe.base],
            additional: [...formData.recipe.additional],
          })
        : formData.recipe;

      const data = {
        ...formData,
        recipe,
        ...(forcedStatus ? { status: forcedStatus, isValidated: isCatalogStatus(forcedStatus) } : {}),
        authorId: auth.currentUser?.uid,
        authorName: auth.currentUser?.displayName || 'Anónimo',
      };
      // Estado que reflejará la ficha tras el guardado (para el baseline).
      let savedSnapshot: Partial<Glaze> = formData;
      let savedStatus = (forcedStatus ?? data.status) as GlazeStatus | undefined;
      let savedId = effectiveId;

      if (effectiveId && activeCopyIndex >= 0) {
        // Control de concurrencia: la transacción comprueba contra el servidor
        // que nadie ha cambiado el contenido de la ficha desde que se cargó.
        const currentCopies = [...(formData.copies || [])];
        if (!currentCopies[activeCopyIndex]) {
          throw new Error('La copia ya no existe. No se ha guardado nada.');
        }

        currentCopies[activeCopyIndex] = buildCopyFromActiveForm(
          activeCopyIndex + 1,
          currentCopies[activeCopyIndex],
          false,
          forcedStatus,
        );
        savedStatus = currentCopies[activeCopyIndex].status as GlazeStatus;
        const savedActiveCopy = currentCopies[activeCopyIndex];

        // Solo se toca el array de copias: la ficha original y el resto de
        // copias conservan su estado y sus datos intactos.
        const afterSave = await glazeRepo.saveCopies(effectiveId, currentCopies, originalData || {});
        setOriginalData(afterSave);
        savedSnapshot = { ...savedActiveCopy, copies: afterSave.copies || [] };
        setFormData(savedSnapshot);
      } else if (effectiveId) {
        const nextData = {
          ...data,
          isValidated: isCatalogStatus(data.status as GlazeStatus),
          copies: formData.copies || originalData?.copies || [],
        } as Glaze;
        // `saveContent` no toca `copies` y comprueba, dentro de la misma
        // transacción, que el contenido del servidor sigue siendo el que el
        // usuario tenía en pantalla.
        const afterSave = await glazeRepo.saveContent(effectiveId, nextData, originalData || {});
        setOriginalData(afterSave);
        setFormData(afterSave);
        savedSnapshot = afterSave;
      } else {
        const newId = await glazeRepo.create(data);
        // Guardamos el id para que un segundo guardado actualice la ficha
        // recién creada en lugar de insertar un duplicado.
        savedGlazeIdRef.current = newId;
        savedId = newId;
        savedSnapshot = formData;
      }
      // Registro de actividad para el historial del dashboard. No bloquea el guardado.
      if (savedId) {
        glazeRepo.logActivity({
          type: 'edit',
          glazeId: savedId,
          name: formData.name || '',
          code: formData.code,
          byName: auth.currentUser?.displayName || 'Anónimo',
        }).catch(error => console.error('Error registrando actividad:', error));
      }
      // Tras guardar, la ficha NO se cierra: se mantiene abierta para seguir
      // editando. Se actualiza el baseline para que el estado quede "limpiado".
      baselineRef.current = JSON.stringify(sanitizeForFirestore(savedSnapshot));
      setDirty(false);
      setLastSaved(true);
      window.setTimeout(() => setLastSaved(false), 3000);
      onSuccess(savedStatus);
    } catch (error) {
      if (error instanceof GlazeConflictError) {
        // No es un fallo: se detiene el guardado y se ofrece decidir al usuario.
        pendingConflictRef.current = {
          kind: activeCopyIndex >= 0 ? 'copies' : 'content',
          forcedStatus,
        };
        const remote = await glazeRepo.get(effectiveId || '').catch(() => null);
        setConflict({
          fields: error.conflictingFields,
          remoteEditor: remote?.authorName && remote.authorName !== (auth.currentUser?.displayName || '')
            ? remote.authorName
            : '',
        });
        return;
      }
      console.error('Error guardando la ficha:', error);
      const raw = error instanceof Error ? error.message : String(error);
      const isUndefined = /undefined/i.test(raw);
      alert(
        isUndefined
          ? 'Error al guardar: hay un campo con valor indefinido (undefined). Revisa los módulos técnicos.'
          : `No se pudo guardar la ficha. ${raw}`,
      );
    } finally {
      setLoading(false);
    }
  };

  /** Descarta lo local y vuelve a cargar la versión del servidor. */
  const handleConflictReload = useCallback(async () => {
    if (!effectiveId) return;
    setConflictSaving(true);
    try {
      const fresh = await glazeRepo.getWithCopies(effectiveId);
      if (!fresh) {
        setLoadError('No se ha encontrado la ficha. Puede que se haya eliminado.');
        setConflict(null);
        return;
      }
      const copy = activeCopyIndex >= 0 ? fresh.copies?.[activeCopyIndex] : null;
      const nextForm = copy ? { ...copy, copies: fresh.copies || [] } : fresh;
      setOriginalData(fresh);
      setFormData(nextForm);
      baselineRef.current = JSON.stringify(sanitizeForFirestore(nextForm));
      setDirty(false);
      setConflict(null);
      setFlashMessage('Ficha recargada con la versión más reciente.');
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudo recargar la ficha.');
    } finally {
      setConflictSaving(false);
    }
  }, [effectiveId, activeCopyIndex]);

  /** Repite el guardado indicando que sobrescriba los campos en conflicto. */
  const handleConflictOverwrite = async () => {
    if (!effectiveId) return;
    setConflictSaving(true);
    try {
      if (pendingConflictRef.current?.kind === 'copies') {
        const currentCopies = [...(formData.copies || [])];
        if (!currentCopies[activeCopyIndex]) throw new Error('La copia ya no existe.');
        currentCopies[activeCopyIndex] = buildCopyFromActiveForm(
          activeCopyIndex + 1,
          currentCopies[activeCopyIndex],
          false,
          pendingConflictRef.current.forcedStatus,
        );
        const afterSave = await glazeRepo.saveCopies(effectiveId, currentCopies, originalData || {}, true);
        setOriginalData(afterSave);
        const nextForm = { ...currentCopies[activeCopyIndex], copies: afterSave.copies || [] } as Partial<Glaze>;
        setFormData(nextForm);
        baselineRef.current = JSON.stringify(sanitizeForFirestore(nextForm));
        setDirty(false);
        setConflict(null);
        pendingConflictRef.current = null;
        setLastSaved(true);
        window.setTimeout(() => setLastSaved(false), 3000);
        setFlashMessage('Ficha guardada: tu versión ha predominado en los campos en conflicto.');
      } else {
        const nextData = {
          ...formData,
          isValidated: isCatalogStatus(formData.status as GlazeStatus),
          copies: formData.copies || originalData?.copies || [],
        } as Glaze;
        const afterSave = await glazeRepo.saveContent(effectiveId, nextData, originalData || {}, true);
        setOriginalData(afterSave);
        setFormData(afterSave);
        baselineRef.current = JSON.stringify(sanitizeForFirestore(afterSave));
        setDirty(false);
        setConflict(null);
        pendingConflictRef.current = null;
        setLastSaved(true);
        window.setTimeout(() => setLastSaved(false), 3000);
        setFlashMessage('Ficha guardada: tu versión ha predominado en los campos en conflicto.');
      }
    } catch (error) {
      console.error('Error al sobrescribir tras conflicto:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar la ficha.');
    } finally {
      setConflictSaving(false);
    }
  };

  const saveMenuOptions: Array<{ value: GlazeStatus; label: string; icon: typeof Save }> = [
    { value: 'published', label: 'Repositorio', icon: Save },
    { value: 'draft', label: 'Borrador pruebas', icon: Copy },
    { value: 'validated', label: 'Formulados', icon: FolderOpen },
  ];

  const handleSaveTo = async (target: GlazeStatus) => {
    setSaveMenuOpen(false);
    if (!auth.currentUser) {
      alert('Debes iniciar sesión para guardar la ficha.');
      return;
    }
    setSaveSaving(target);
    try {
      await handleSubmit(
        { preventDefault: () => {} } as React.FormEvent,
        target,
      );
      setFlashMessage(target === 'draft'
        ? 'Ficha guardada en Borrador pruebas'
        : target === 'validated'
          ? 'Ficha guardada en Formulados'
          : 'Ficha guardada en Repositorio');
    } catch (error) {
      console.error('Error guardando en sección:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar la ficha en esa sección.');
    } finally {
      setSaveSaving(null);
    }
  };

  const [flashMessage, setFlashMessage] = useState('');
  useEffect(() => {
    if (!flashMessage) return;
    const timer = window.setTimeout(() => setFlashMessage(''), 2600);
    return () => window.clearTimeout(timer);
  }, [flashMessage]);
  const activeCopy = activeCopyIndex >= 0 && formData.recipe ? formData as GlazeCopy : null;
  const showOnlyActiveVersion = isCatalogStatus(formData.status as GlazeStatus);
  const copySelectorIndexes = showOnlyActiveVersion && activeCopyIndex >= 0 ? [activeCopyIndex] : [0, 1, 2];
  const storedCopies = getStoredCopies();

  // Botón «Guardar» y menú «Guardar en…». En escritorio va en la cabecera; en
  // móvil en una barra fija abajo, para no tener que volver arriba del todo
  // tras rellenar una ficha larga.
  const renderSaveControls = (placement: 'up' | 'down') => (
    <>
          <button 
            type="submit" 
            disabled={loading || codeDuplicate}
            title={`Guarda la ficha en la sección donde ya está. Usa el desplegable para cambiarla.`}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[#1A1A1A] px-6 text-sm font-semibold text-white hover:bg-black disabled:opacity-50 lg:h-11 lg:flex-none"
          >
            {loading ? <Spinner className="h-4 w-4 animate-spin" /> : <Save size={18} />}
            Guardar ficha
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setSaveMenuOpen((prev) => !prev)}
              title="Guardar en otra sección"
              aria-label="Guardar en otra sección"
              className="flex h-12 w-12 items-center justify-center rounded-full border border-[#E6E6E6] bg-[#FDFDFD] text-[#1A1A1A] hover:bg-[#F5F5F5] lg:h-11 lg:w-11"
              aria-haspopup="menu"
              aria-expanded={saveMenuOpen}
            >
              <ChevronDown size={16} className={cn(placement === 'up' && 'rotate-180')} />
            </button>
            <AnimatePresence>
              {saveMenuOpen && (
                <>
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="fixed inset-0 z-40"
                    onClick={() => setSaveMenuOpen(false)}
                  />
                  <motion.div
                    initial={{ opacity: 0, y: placement === 'up' ? -8 : 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: placement === 'up' ? -8 : 8, scale: 0.98 }}
                    className={cn(
                      "absolute right-0 z-50 w-56 overflow-hidden rounded-2xl border border-[#E6E6E6] bg-white shadow-xl",
                      placement === 'up' ? "bottom-full mb-2" : "top-full mt-2"
                    )}
                    role="menu"
                  >
                    {saveMenuOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        disabled={saveSaving === option.value}
                        onClick={() => handleSaveTo(option.value)}
                        role="menuitem"
                        className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-[#1A1A1A] transition-colors hover:bg-[#F5F5F5] disabled:opacity-50"
                      >
                        {saveSaving === option.value ? (
                          <Spinner className="h-4 w-4 animate-spin text-[#EE3B2B]" />
                        ) : (
                          <option.icon size={16} className="text-[#6B6B6B]" />
                        )}
                        <span className="flex-1">Guardar en {option.label}</span>
                        {activeCopyIndex >= 0
                          ? activeCopy?.status === option.value
                          : formData.status === option.value ? <CheckCircle2 size={16} className="text-[#1A1A1A]" /> : null}
                      </button>
                    ))}
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
    </>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-24 lg:space-y-6 lg:pb-0">
      {loadError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-700">
          {loadError}
        </div>
      )}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              if (dirty) {
                const confirmed = window.confirm(
                  'Tienes cambios sin guardar. ¿Quieres cerrar la ficha sin guardar?',
                );
                if (!confirmed) return;
              }
              onCancel();
            }}
            className="-ml-1 flex h-11 items-center gap-2 rounded-full pl-1 pr-3 text-sm font-medium hover:bg-[#EAEAEA]"
          >
            <ArrowLeft size={20} strokeWidth={1.7} />
            Cerrar
          </button>
          <div className="flex items-center gap-2">
            {glazeId && (
              <button
                type="button"
                onClick={handleDuplicate}
                disabled={duplicating || loading || storedCopies.length >= 3}
                title={storedCopies.length >= 3 ? 'Máximo 3 copias' : 'Duplicar ficha'}
                className="flex h-11 items-center gap-2 rounded-full border border-[#E6E6E6] bg-[#FDFDFD] px-4 text-[13px] font-medium hover:bg-[#F2F2F2] disabled:opacity-50"
              >
                {duplicating ? <Spinner className="h-4 w-4 animate-spin" /> : <Copy size={17} strokeWidth={1.7} />}
                <span>{storedCopies.length >= 3 ? 'Máx. 3 copias' : 'Duplicar'}</span>
              </button>
            )}
            {glazeId && (activeCopyIndex >= 0 || canDeleteGlaze) && (
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                aria-label={activeCopyIndex >= 0 ? 'Eliminar copia' : 'Eliminar ficha'}
                title={activeCopyIndex >= 0 ? 'Eliminar copia' : 'Eliminar ficha'}
                className="flex h-11 items-center gap-2 rounded-full border border-[#F3C9C4] bg-[#FDFDFD] px-3.5 text-[13px] font-medium text-[#C5221A] hover:bg-[#FCE6E4] disabled:opacity-50"
              >
                {deleting ? <Spinner className="h-4 w-4 animate-spin" /> : <Trash2 size={17} strokeWidth={1.7} />}
                <span className="max-sm:sr-only">{activeCopyIndex >= 0 ? 'Eliminar copia' : 'Eliminar'}</span>
              </button>
            )}
            <div className="hidden items-center gap-3 lg:flex">
              {renderSaveControls('down')}
            </div>
          </div>
        </div>

        <div className="px-1 lg:px-0">
          <h1 className="text-[28px] font-bold leading-[34px] tracking-[-0.6px]">{glazeId ? 'Editar esmalte' : 'Nueva ficha'}</h1>
          <p className="mt-1 text-sm text-[#6B6B6B]">Completa los datos técnicos del laboratorio.</p>
        </div>

        {glazeId && (
          <div className="-mx-3 overflow-x-auto px-3 [scrollbar-width:none] lg:mx-0 lg:px-0" role="tablist" aria-label="Versiones de la ficha">
            <div className="inline-flex gap-1 rounded-full bg-[#EAEAEA] p-1">
              <button
                type="button"
                role="tab"
                aria-selected={activeCopyIndex === -1}
                onClick={selectOriginal}
                className={cn("h-9 whitespace-nowrap rounded-full px-4 text-[13px] transition-colors", activeCopyIndex === -1 ? 'bg-[#FDFDFD] font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.1)]' : 'text-[#6B6B6B] hover:text-[#1A1A1A]')}
              >
                Original
              </button>
              {copySelectorIndexes.map((index) => {
                const copy = storedCopies[index];
                return (
                  <button
                    key={copy?.copyId || index}
                    type="button"
                    role="tab"
                    aria-selected={activeCopyIndex === index}
                    disabled={!copy}
                    onClick={() => selectCopy(index)}
                    className={cn("h-9 whitespace-nowrap rounded-full px-4 text-[13px] transition-colors", activeCopyIndex === index ? 'bg-[#FDFDFD] font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.1)]' : 'text-[#6B6B6B] hover:text-[#1A1A1A]', !copy && 'cursor-not-allowed opacity-40')}
                  >
                    Copia {index + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(lastSaved || flashMessage) && (
          <div role="status" className="flex flex-wrap gap-2">
            {lastSaved && (
              <span className="flex items-center gap-2 rounded-full bg-[#E3F4EA] px-4 py-2 text-[13px] font-medium text-[#246B46]">
                <CheckCircle2 size={16} /> Ficha guardada
              </span>
            )}
            {flashMessage && (
              <span className="flex items-center gap-2 rounded-full bg-[#F9EEE2] px-4 py-2 text-[13px] font-medium">
                <CheckCircle2 size={16} className="text-[#EE3B2B]" /> {flashMessage}
              </span>
            )}
          </div>
        )}

        <details open={!glazeId} className="group rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:max-w-2xl">
          <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2 text-sm font-bold">
              <FileInput size={18} strokeWidth={1.7} className="text-[#EE3B2B]" />
              Importar receta
              <span className="font-normal text-[#737373]">Glazy, Excel o foto</span>
            </span>
            <ChevronDown size={18} strokeWidth={1.7} className="shrink-0 text-[#737373] transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-3 border-t border-[#EFEFEF] p-4">
            <DataNoticeBanner notice={dataNotice} onDismiss={() => setDataNotice(null)} />
            <div className="flex gap-2">
              <input
                type="url"
                value={sourceUrl}
                onChange={(event) => {
                  setSourceUrl(event.target.value);
                  setSourceError('');
                }}
                placeholder="Pega una URL de receta Glazy..."
                aria-label="URL de receta en Glazy"
                className="h-11 min-w-0 flex-1 rounded-full border border-[#E6E6E6] bg-[#F5F5F5] px-4 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
              />
              <button
                type="button"
                onClick={loadSourceFormula}
                disabled={sourceLoading}
                className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-[#1A1A1A] px-4 text-[13px] font-semibold text-white hover:bg-black disabled:opacity-70"
              >
                {sourceLoading ? <Spinner className="h-4 w-4 animate-spin" /> : <FileInput size={17} />}
                Cargar
              </button>
            </div>
            {sourceError && <p className="text-xs font-medium text-[#C5221A]">{sourceError}</p>}
            {bulkImportMessage && <p className="text-xs font-medium text-[#6B6B6B]">{bulkImportMessage}</p>}
            <div className="grid grid-cols-2 gap-2">
              <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[#E6E6E6] px-3 text-center text-[13px] font-medium hover:bg-[#F2F2F2]">
                {bulkImporting ? <Spinner className="h-4 w-4 animate-spin" /> : <Upload size={16} strokeWidth={1.7} />}
                Subir Excel
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.tsv"
                  className="hidden"
                  disabled={bulkImporting}
                  onChange={handleBulkSourceImport}
                />
              </label>
              <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[#E6E6E6] px-3 text-center text-[13px] font-medium hover:bg-[#F9EEE2]">
                {imageExtracting ? <Spinner className="h-4 w-4 animate-spin" /> : <ImageIcon size={16} strokeWidth={1.7} className="text-[#EE3B2B]" />}
                {imageExtracting ? 'Leyendo con IA…' : 'Leer foto con IA'}
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  disabled={imageExtracting}
                  onChange={handleRecipeExtraction}
                />
              </label>
            </div>
            <p className="text-xs leading-4 text-[#737373]">El Excel puede traer URLs de Glazy o tablas de recetas. Con la foto, la IA lee la receta y rellena la fórmula.</p>
            {imageError && <p className="text-xs font-medium text-[#C5221A]">{imageError}</p>}
            {imageMessage && <p className="text-xs font-medium text-[#6B6B6B]">{imageMessage}</p>}
          </div>
        </details>
      </div>

      {activeCopy && (
        <div className="rounded-2xl border border-[#EE3B2B]/20 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-col gap-6 lg:flex-row">
            <div className="w-full overflow-hidden rounded-2xl bg-[#F5F5F5] lg:w-56">
              {activeCopy.mainImage ? (
                <img src={activeCopy.mainImage} className="aspect-square h-full w-full object-cover" alt={activeCopy.name} referrerPolicy="no-referrer" />
              ) : (
                <div className="flex aspect-square items-center justify-center text-[#A3A3A3]">
                  <ImageIcon size={36} strokeWidth={1} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-medium text-[#6B6B6B]">Visor de copia interna</p>
                  <h4 className="mt-1 text-xl font-semibold tracking-tight">{activeCopy.name}</h4>
                  <p className="mt-1 font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#6B6B6B]">{activeCopy.code}</p>
                </div>
                <span className="w-fit rounded-full bg-[#F5F5F5] px-3 py-1 text-xs font-semibold text-[#6B6B6B]">
                  {STATUS_LABELS[activeCopy.status]}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                <div>
                  <p className="text-xs font-medium text-[#6B6B6B]">Color</p>
                  <p className="mt-1 text-sm font-medium">{activeCopy.color}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[#6B6B6B]">Acabado</p>
                  <p className="mt-1 text-sm font-medium">{activeCopy.finish}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[#6B6B6B]">Textura</p>
                  <p className="mt-1 text-sm font-medium">{activeCopy.texture}</p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[#6B6B6B]">Atmósfera</p>
                  <p className="mt-1 text-sm font-medium">{activeCopy.atmosphere || 'Oxidación'}</p>
                </div>
              </div>
              <div className="grid gap-5 border-t border-[#E6E6E6] pt-5 lg:grid-cols-2">
                <div>
                  <h5 className="text-sm font-semibold text-[#1A1A1A]">Composición Base</h5>
                  <div className="mt-3 space-y-2">
                    {activeCopy.recipe.base.map((item, index) => (
                      <div key={`${item.material}-${index}`} className="flex justify-between gap-4 text-sm">
                        <span className="truncate">{item.material}</span>
                        <span className="font-mono">{item.amount}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <h5 className="text-sm font-semibold text-[#1A1A1A]">Adicionales</h5>
                  <div className="mt-3 space-y-2">
                    {activeCopy.recipe.additional.length > 0 ? activeCopy.recipe.additional.map((item, index) => (
                      <div key={`${item.material}-${index}`} className="flex justify-between gap-4 text-sm">
                        <span className="truncate">{item.material}</span>
                        <span className="font-mono">{item.amount}</span>
                      </div>
                    )) : (
                      <p className="text-sm text-[#6B6B6B]">Sin adicionales</p>
                    )}
                  </div>
                </div>
              </div>
              {activeCopy.observations && (
                <p className="border-t border-[#E6E6E6] pt-5 text-sm leading-relaxed text-[#6B6B6B]">{activeCopy.observations}</p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-6">
        {/* Left Column: Info */}
        <div className="space-y-4 lg:col-span-2 lg:space-y-6">
          <div className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6 space-y-5">
            <div className="grid grid-cols-1 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Nombre del Esmalte</label>
                <input 
                  required
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white" 
                  placeholder="Ej. Azul Cobalto Profundo"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Código</label>
                <div className="flex items-center gap-2">
                  <input 
                    value={formData.code}
                    onChange={e => {
                      setCodeManuallyEdited(true);
                      setFormData({ ...formData, code: e.target.value.toUpperCase() });
                    }}
                    className={`flex-1 rounded-xl border bg-[#F5F5F5] px-4 py-3 text-sm font-mono font-bold outline-none ${
                      codeDuplicate 
                        ? 'border-red-400 bg-red-50 text-red-700' 
                        : 'border-[#E6E6E6] text-[#1A1A1A] focus:border-[#1A1A1A] focus:bg-white'
                    }`}
                  />
                  <div className="group relative">
                    <Info size={16} className="text-[#A3A3A3]" />
                    <div className="absolute bottom-full right-0 mb-2 hidden w-56 rounded-lg bg-[#1A1A1A] p-2 text-[10px] text-white group-hover:block z-50">
                      Formato: COLOR-ACABADO-USO-NÚMERO-VARIANTE. Puedes editarlo manualmente.
                    </div>
                  </div>
                </div>
                {codeDuplicate && (
                  <p className="flex items-center gap-1 text-xs font-medium text-red-600">
                    <AlertCircle size={14} />
                    Este código ya existe. Modifícalo para continuar.
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Color</label>
                <select 
                  value={formData.color}
                  onChange={e => setFormData({ ...formData, color: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  {CATEGORIES.color.map(c => <option key={c.label} value={c.label}>{c.label} ({c.code})</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Acabado</label>
                <select 
                  value={formData.finish}
                  onChange={e => setFormData({ ...formData, finish: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  {CATEGORIES.finish.map(c => <option key={c.label} value={c.label}>{c.label} ({c.code})</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Uso</label>
                <select 
                  value={formData.usage?.[0] || ''}
                  onChange={e => setFormData({ ...formData, usage: [e.target.value] })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  {CATEGORIES.usage.map(c => <option key={c.label} value={c.label}>{c.label} ({c.code})</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Variante (Opcional)</label>
                <input 
                  value={variant}
                  onChange={e => setVariant(e.target.value.toUpperCase().slice(0, 1))}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white" 
                  placeholder="Ej. A"
                  maxLength={1}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Textura</label>
                <select 
                  value={formData.texture}
                  onChange={e => setFormData({ ...formData, texture: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  {CATEGORIES.texture.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-semibold text-[#1A1A1A]">Observaciones</label>
              <textarea 
                value={formData.observations}
                onChange={e => setFormData({ ...formData, observations: e.target.value })}
                rows={4}
                className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white" 
                placeholder="Notas sobre el comportamiento, defectos o consejos..."
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Temperatura</label>
                <input 
                  value={formData.temperature || ''}
                  onChange={e => setFormData({ ...formData, temperature: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white" 
                  placeholder="Ej. 1280°C"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Atmósfera</label>
                <select 
                  value={formData.atmosphere || 'Oxidación'}
                  onChange={e => setFormData({ ...formData, atmosphere: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  <option value="Oxidación">Oxidación</option>
                  <option value="Reducción">Reducción</option>
                  <option value="Neutra">Neutra</option>
                  <option value="Híbrida">Híbrida</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-[#1A1A1A]">Pasta</label>
                <select 
                  value={formData.clayBody || 'Gres / Porcelana'}
                  onChange={e => setFormData({ ...formData, clayBody: e.target.value })}
                  className="w-full rounded-[10px] border border-[#E6E6E6] bg-[#F5F5F5] px-4 py-3 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white"
                >
                  <option value="Gres / Porcelana">Gres / Porcelana</option>
                  <option value="Porcelana">Porcelana</option>
                  <option value="Gres">Gres</option>
                  <option value="Loza">Loza</option>
                  <option value="Terracota">Terracota</option>
                  <option value="Bisque">Bisque</option>
                </select>
              </div>
            </div>
          </div>

          {/* Recipe Module */}
          <div className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6 space-y-6">
            <div className="flex flex-col gap-4 border-b border-[#F2F2F2] pb-6 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h4 className="text-base font-bold tracking-[-0.15px]">Módulo de Receta</h4>
                <p className="text-xs text-[#6B6B6B]">Cálculo inteligente de base y adicionales.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowRecalculo(true)}
                  className="flex h-10 items-center gap-2 rounded-full bg-[#F9EEE2] px-4 text-[13px] font-semibold text-[#1A1A1A] transition-colors hover:bg-[#F3E2CF] [&_svg]:text-[#EE3B2B]"
                >
                  <RefreshCcw size={14} />
                  Recálculo
                </button>
                <div className="flex w-full items-center gap-2 rounded-xl bg-[#F2F2F2] p-1 sm:w-auto">
                  <button 
                    type="button"
                    onClick={() => setCalcMode('percent')}
                    className={cn("min-h-9 flex-1 rounded-lg px-4 py-1.5 text-xs font-medium transition-all sm:flex-none", calcMode === 'percent' ? "bg-white text-[#1A1A1A] shadow-sm" : "text-[#6B6B6B]")}
                  >
                    Porcentaje (%)
                  </button>
                  <button 
                    type="button"
                    onClick={() => setCalcMode('grams')}
                    className={cn("min-h-9 flex-1 rounded-lg px-4 py-1.5 text-xs font-medium transition-all sm:flex-none", calcMode === 'grams' ? "bg-white text-[#1A1A1A] shadow-sm" : "text-[#6B6B6B]")}
                  >
                    Gramos (g)
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h5 className="text-sm font-semibold text-[#1A1A1A]">Base Principal</h5>
                <button type="button" onClick={() => addRecipeRow('base')} aria-label="Añadir material" className="-mr-2 flex h-10 w-10 items-center justify-center text-[#6B6B6B] hover:text-[#1A1A1A]"><Plus size={18} /></button>
              </div>
              <div className="space-y-1.5">
                {formData.recipe?.base.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2 sm:gap-3">
                    <AutocompleteInput 
                      value={item.material}
                      onChange={val => handleRecipeChange('base', idx, 'material', val)}
                      wrapperClassName="min-w-0 flex-1"
                      inputClassName="w-full rounded-xl border border-[#E6E6E6] bg-[#F5F5F5] px-3 py-2.5 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white sm:px-4" 
                      placeholder="Materia prima"
                    />
                    <div className="flex shrink-0 items-center gap-1 sm:gap-3">
                      <AmountInput
                        value={item.amount}
                        label={`Cantidad de ${item.material || 'material'}`}
                        onCommit={next => handleRecipeChange('base', idx, 'amount', next)}
                      />
                      <button type="button" onClick={() => removeRecipeRow('base', idx)} aria-label="Quitar material" className="flex h-10 w-9 items-center justify-center text-[#A3A3A3] hover:text-red-500 sm:w-auto"><Trash2 size={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-col gap-2 rounded-xl bg-[#F5F5F5] p-4 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-sm font-semibold">Total Base</span>
                <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-4">
                  {baseTotal !== 100 && calcMode === 'percent' && (
                    <span className="flex items-center gap-1 text-[10px] font-bold text-amber-600 uppercase">
                      <AlertCircle size={12} /> No suma 100%
                    </span>
                  )}
                  <span className="text-lg font-bold">{baseTotal.toFixed(1)}{calcMode === 'percent' ? '%' : 'g'}</span>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h5 className="text-sm font-semibold text-[#1A1A1A]">Adicionales (Colorantes, Opacificantes...)</h5>
                <button type="button" onClick={() => addRecipeRow('additional')} aria-label="Añadir material" className="-mr-2 flex h-10 w-10 items-center justify-center text-[#6B6B6B] hover:text-[#1A1A1A]"><Plus size={18} /></button>
              </div>
              <div className="space-y-1.5">
                {formData.recipe?.additional.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2 sm:gap-3">
                    <AutocompleteInput 
                      value={item.material}
                      onChange={val => handleRecipeChange('additional', idx, 'material', val)}
                      wrapperClassName="min-w-0 flex-1"
                      inputClassName="w-full rounded-xl border border-[#E6E6E6] bg-[#F5F5F5] px-3 py-2.5 text-sm outline-none focus:border-[#1A1A1A] focus:bg-white sm:px-4" 
                      placeholder="Materia prima"
                    />
                    <div className="flex shrink-0 items-center gap-1 sm:gap-3">
                      <AmountInput
                        value={item.amount}
                        label={`Cantidad de ${item.material || 'extra'}`}
                        onCommit={next => handleRecipeChange('additional', idx, 'amount', next)}
                      />
                      <button type="button" onClick={() => removeRecipeRow('additional', idx)} aria-label="Quitar material" className="flex h-10 w-9 items-center justify-center text-[#A3A3A3] hover:text-red-500 sm:w-auto"><Trash2 size={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <GlazeTechModules value={formData} onChange={setFormData} />

        {/* Right Column: Media & Status */}
        <div className="space-y-4 lg:space-y-6">
          <div className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-[#1A1A1A]">Imagen Principal</h4>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#1A1A1A] hover:opacity-70 transition-all">
                {imageUploading ? <Spinner className="h-3.5 w-3.5 animate-spin" /> : <Upload size={14} />}
                {imageUploading ? 'Subiendo...' : 'Subir Archivo'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  disabled={imageUploading}
                  onChange={(e) => handleImageUpload(e)}
                />
              </label>
            </div>
            {imageError && (
              <p className="flex items-center gap-2 text-xs font-medium text-red-600">
                <AlertCircle size={14} />
                {imageError}
              </p>
            )}
            <div className="group relative aspect-square overflow-hidden rounded-2xl bg-[#F5F5F5] border-2 border-dashed border-[#E6E6E6] flex flex-col items-center justify-center text-[#A3A3A3] hover:border-[#1A1A1A] hover:text-[#1A1A1A] transition-all">
              {formData.mainImage ? (
                <>
                  <img src={formData.mainImage} className="h-full w-full object-cover" alt="Preview" referrerPolicy="no-referrer" />
                  <button
                    type="button"
                    onClick={() => {
                      if (!window.confirm('¿Estás seguro de que quieres eliminar esta foto?')) return;
                      setFormData({ ...formData, mainImage: '' });
                    }}
                    className="absolute right-3 top-3 flex items-center gap-1.5 rounded-lg bg-white/90 px-2.5 py-1.5 text-xs font-semibold text-red-500 shadow-sm backdrop-blur-sm transition-all hover:bg-red-500 hover:text-white"
                  >
                    <Trash2 size={12} />
                    Eliminar
                  </button>
                </>
              ) : (
                <>
                  <ImageIcon size={40} strokeWidth={1} />
                  <p className="mt-2 text-xs font-semibold text-center">Sin imagen<br/>Sube archivo o pega URL abajo</p>
                </>
              )}
              <input 
                type="text" 
                placeholder="URL de la imagen..."
                value={formData.mainImage}
                onChange={e => setFormData({ ...formData, mainImage: e.target.value })}
                className="absolute bottom-4 left-4 right-4 rounded-lg border border-[#E6E6E6] bg-white/90 px-3 py-1.5 text-[10px] outline-none backdrop-blur-sm focus:border-[#1A1A1A] shadow-sm"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-[#E6E6E6] bg-[#FDFDFD] p-4 shadow-[0_4px_12px_rgba(0,0,0,0.035)] lg:p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-[#1A1A1A]">Galería de Fotos ({formData.gallery?.length || 0})</h4>
            </div>
            {(() => {
              const summary = describeEmbeddedPhotos(formData.mainImage, formData.gallery);
              if (!summary) return null;
              return (
                <p className={`text-[11px] font-medium ${summary.warning ? 'text-amber-600' : 'text-[#6B6B6B]'}`}>
                  {summary.text}
                </p>
              );
            })()}
            <div className="grid grid-cols-2 gap-3">
              {(formData.gallery || []).map((img, idx) => (
                <div key={idx} className="relative rounded-2xl border border-[#E6E6E6] bg-[#F5F5F5] overflow-hidden flex flex-col">
                  <div className="aspect-square overflow-hidden relative">
                    {img ? (
                      <img src={img} className="h-full w-full object-cover" alt={`Gallery ${idx}`} referrerPolicy="no-referrer" />
                    ) : (
                      <div className="flex flex-col items-center justify-center h-full text-[#A3A3A3]">
                        <ImageIcon size={24} strokeWidth={1} />
                        <span className="text-[10px] mt-1 font-bold">Sin imagen</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-1 p-1.5 bg-[#F2F2F2]">
                    <button
                      type="button"
                      disabled={!img}
                      onClick={() => {
                        if (!img) return;
                        const newGallery = [...(formData.gallery || [])];
                        newGallery[idx] = formData.mainImage || '';
                        const oldMain = formData.mainImage;
                        const cleanGallery = newGallery.filter(Boolean);
                        setFormData({ ...formData, mainImage: img, gallery: oldMain ? cleanGallery : cleanGallery.filter((photo) => photo !== img) });
                      }}
                      className="rounded-lg bg-white px-2 py-1 text-xs font-semibold text-[#1A1A1A] border border-[#E6E6E6] transition-all hover:bg-[#1A1A1A] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-[#1A1A1A]"
                    >
                      Principal
                    </button>
                    <label className="rounded-lg bg-white px-2 py-1 text-xs font-semibold text-[#1A1A1A] border border-[#E6E6E6] hover:bg-[#1A1A1A] hover:text-white transition-all cursor-pointer">
                      Subir
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handleImageUpload(e, idx)}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (!window.confirm('¿Estás seguro de que quieres eliminar esta foto?')) return;
                        const newGallery = formData.gallery?.filter((_, i) => i !== idx);
                        setFormData({ ...formData, gallery: newGallery });
                      }}
                      className="rounded-lg bg-white px-2 py-1 text-xs font-semibold text-red-500 border border-red-200 hover:bg-red-500 hover:text-white transition-all"
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
              ))}
              {(formData.gallery?.length || 0) < 8 ? (
                <label className="flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#E6E6E6] text-[#A3A3A3] transition-all hover:border-[#1A1A1A] hover:text-[#1A1A1A] hover:bg-[#F2F2F2] cursor-pointer">
                  {imageUploading ? <Spinner className="h-6 w-6 animate-spin" /> : <Plus size={24} />}
                  <span className="text-xs font-semibold mt-1">{imageUploading ? 'Subiendo...' : 'Añadir Foto'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={imageUploading}
                    onChange={(e) => {
                      handleImageUpload(e, -1);
                    }}
                  />
                </label>
              ) : (
                <div className="flex aspect-square flex-col items-center justify-center rounded-2xl border border-[#E6E6E6] bg-[#F2F2F2] text-[#A3A3A3]">
                  <span className="text-xs font-semibold px-4 text-center">Límite de Galería Alcanzado</span>
                </div>
              )}
            </div>
            {(formData.gallery?.length || 0) >= 4 && (
              <p className="text-[10px] text-amber-600 mt-2 font-medium">Nota: Guarda la ficha continuamente. Múltiples fotos consumen capacidad del documento gratis.</p>
            )}
          </div>

          <div className="space-y-2 rounded-2xl bg-[#F9EEE2] p-4 lg:p-6">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Info size={15} className="text-[#EE3B2B]" />
              Consejo Técnico
            </div>
            <p className="text-[13px] leading-[18px] text-[#4A4A4A]">
              Recuerda que los adicionales no se suman al total base. El sistema los calcula de forma independiente para mantener la pureza de la fórmula.
            </p>
          </div>
        </div>
      </div>

      {/* Barra fija de guardado en móvil/tablet */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E6E6E6] bg-[#FDFDFD]/95 px-3 backdrop-blur-md pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.04)] lg:hidden">
        {(lastSaved || flashMessage) && (
          <p className="mb-2 flex items-center justify-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 size={14} />
            {flashMessage || 'Ficha guardada'}
          </p>
        )}
        <div className="flex items-center gap-2">
          {renderSaveControls('up')}
        </div>
      </div>

      <RecalculoModal
        open={showRecalculo}
        onClose={() => setShowRecalculo(false)}
        recipe={formData.recipe || { base: [], additional: [] }}
        onApply={(result) => {
          const recipe = buildRecalculatedRecipe(result);
          setFormData((prev) => ({ ...prev, recipe }));
          setShowRecalculo(false);
        }}
      />

      <ConflictModal
        open={conflict !== null}
        fields={conflict?.fields || []}
        remoteEditor={conflict?.remoteEditor}
        saving={conflictSaving}
        onReload={handleConflictReload}
        onOverwrite={handleConflictOverwrite}
        onClose={() => {
          setConflict(null);
          pendingConflictRef.current = null;
        }}
      />
    </form>
  );
}
