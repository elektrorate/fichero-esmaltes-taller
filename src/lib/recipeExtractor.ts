// Extracción de fórmulas de esmalte desde una imagen con Gemini, a través de
// la función serverless api/extract-recipe.ts. La imagen se redimensiona en el
// navegador antes de enviarla para limitar el consumo de tokens.

export interface ExtractedLine {
  material: string;
  amount: number;
  unit?: '%' | 'g';
}

export interface ParsedExtraction {
  name?: string;
  base: ExtractedLine[];
  additional: ExtractedLine[];
}

export interface ExtractionResult {
  ok: boolean;
  error?: string;
  data?: ParsedExtraction;
}

export interface BuiltRecipe {
  base: Array<{ material: string; amount: number }>;
  additional: Array<{ material: string; amount: number }>;
  totalBase: number;
}

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(file);
  });

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo interpretar la imagen.'));
    img.src = src;
  });

export const downscaleImage = async (dataUrl: string, maxDim = 1600): Promise<string> => {
  const img = await loadImage(dataUrl);
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Tu navegador no permite procesar la imagen.');
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.85);
};

const toAmount = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
};

const normalizeLines = (value: unknown): ExtractedLine[] => {
  if (!Array.isArray(value)) return [];
  const lines: ExtractedLine[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const material = String(record.material ?? '').trim();
    const amount = toAmount(record.amount);
    if (!material || !Number.isFinite(amount) || amount <= 0) continue;
    const unit = record.unit === 'g' ? 'g' : '%';
    lines.push({ material, amount, unit });
  }
  return lines;
};

export const parseExtractionJson = (raw: unknown): ParsedExtraction | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name.trim() : undefined;
  const base = normalizeLines(record.base);
  const additional = normalizeLines(record.additional);
  if (base.length === 0 && additional.length === 0) return null;
  return { ...(name ? { name } : {}), base, additional };
};

const parseModelContent = (content: string): ParsedExtraction | null => {
  const cleaned = content.replace(/```(?:json)?/gi, '').trim();
  const candidates = [cleaned];
  const tryParse = (text: string): ParsedExtraction | null => {
    try {
      return parseExtractionJson(JSON.parse(text));
    } catch {
      return null;
    }
  };
  for (const candidate of candidates) {
    const parsed = tryParse(candidate);
    if (parsed) return parsed;
  }
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) return tryParse(match[0]);
  return null;
};

export const extractRecipeFromImage = async (
  file: File,
  idToken: string,
): Promise<ExtractionResult> => {
  if (!idToken) {
    return { ok: false, error: 'Tu sesión no es válida. Vuelve a iniciar sesión.' };
  }
  try {
    const raw = await readFileAsDataUrl(file);
    const dataUrl = await downscaleImage(raw);
    const separator = dataUrl.indexOf(',');
    const mimeType = dataUrl.slice(5, separator).replace(/;base64$/, '');
    const base64 = dataUrl.slice(separator + 1);

    // La llamada a Gemini se hace en el servidor (api/extract-recipe.ts) para
    // que la clave no quede expuesta en el JavaScript público.
    const response = await fetch('/api/extract-recipe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ mimeType, data: base64 }),
    });

    const body = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!response.ok) {
      return { ok: false, error: body.error || `Error al leer la imagen (${response.status}).` };
    }

    const parsed = parseModelContent(body.text ?? '');
    if (!parsed) {
      return { ok: false, error: 'No pude extraer materiales de la fórmula en la imagen.' };
    }
    return { ok: true, data: parsed };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Error inesperado al leer la imagen.' };
  }
};

export const extractionToRecipe = (data: ParsedExtraction): BuiltRecipe => ({
  base: data.base.map((line) => ({ material: line.material, amount: line.amount })),
  additional: data.additional.map((line) => ({ material: line.material, amount: line.amount })),
  totalBase: data.base.reduce((sum, line) => sum + line.amount, 0),
});