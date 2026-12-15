// Función serverless de Vercel: lee una fórmula de esmalte desde una imagen
// con Gemini sin exponer la clave en el navegador.
//
// - La clave vive solo en el servidor (variable de entorno GEMINI_API_KEY en
//   Vercel). Antes se usaba VITE_GEMINI_API_KEY, que Vite incrusta en el
//   JavaScript público: cualquiera podía copiarla.
// - Solo responde a miembros del taller. El navegador envía su token de
//   Firebase y aquí se lee `users/{uid}` en Firestore con ese mismo token: si
//   el token es falso o la persona no está registrada, Firestore lo rechaza.

const FIREBASE_PROJECT_ID = 'fichero-esmaltes';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
const MAX_IMAGE_BASE64_CHARS = 6 * 1024 * 1024;
const ALLOWED_MIME = /^image\/(jpeg|png|webp|heic|heif)$/;

const PROMPT = `Extrae la fórmula de esmalte cerámico de esta imagen.
Responde SOLO con JSON con esta forma exacta:
{"name": "nombre de la receta si aparece",
 "base": [{"material": "nombre", "amount": 0, "unit": "%" o "g"}],
 "additional": [{"material": "nombre", "amount": 0, "unit": "%" o "g"}]}
"base" son los materiales principales; "additional" los añadidos (colorantes,
opacificantes, etc., a menudo marcados con "+"). Usa punto decimal.
Si no ves una fórmula, devuelve {"base": [], "additional": []}.`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const uidFromToken = (token: string): string | null => {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.user_id === 'string' ? payload.user_id : null;
  } catch {
    return null;
  }
};

const isWorkshopMember = async (token: string): Promise<boolean> => {
  const uid = uidFromToken(token);
  if (!uid) return false;
  const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  return response.ok;
};

export async function POST(request: Request): Promise<Response> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return json(503, { error: 'La lectura de recetas desde imagen no está configurada (falta GEMINI_API_KEY en Vercel).' });
  }

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || !(await isWorkshopMember(token))) {
    return json(401, { error: 'Tu sesión no es válida. Vuelve a iniciar sesión.' });
  }

  let mimeType = '';
  let data = '';
  try {
    const body = (await request.json()) as { mimeType?: unknown; data?: unknown };
    mimeType = String(body.mimeType ?? '');
    data = String(body.data ?? '');
  } catch {
    return json(400, { error: 'Petición no válida.' });
  }
  if (!ALLOWED_MIME.test(mimeType) || !data || data.length > MAX_IMAGE_BASE64_CHARS) {
    return json(400, { error: 'La imagen no es válida o es demasiado grande.' });
  }

  const gemini = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }, { inlineData: { mimeType, data } }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          // Transcribir una fórmula no necesita razonar a fondo. Con el nivel
          // por defecto (medium) cada lectura tardaba ~35 s.
          thinkingConfig: { thinkingLevel: process.env.GEMINI_THINKING_LEVEL || 'low' },
        },
      }),
    },
  );

  if (!gemini.ok) {
    let detail = `Error de Gemini (${gemini.status}).`;
    try {
      const errorBody = (await gemini.json()) as { error?: { message?: string } };
      if (errorBody.error?.message) detail = errorBody.error.message;
    } catch {
      // sin detalle adicional
    }
    console.error('Gemini error', gemini.status, detail);
    if (/API key not valid|API_KEY_INVALID/.test(detail)) {
      detail = 'La clave de Gemini configurada en Vercel no es válida.';
    }
    return json(502, { error: detail });
  }

  const body = (await gemini.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
  return json(200, { text });
}
