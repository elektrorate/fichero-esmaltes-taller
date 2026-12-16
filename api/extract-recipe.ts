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
// El modelo ligero lee las fórmulas igual de bien y responde en ~2 s; el
// grande (que tardaba 15-35 s) queda de respaldo si el ligero falla.
// GEMINI_FALLBACK_MODEL='' en Vercel desactiva el respaldo.
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-3.6-flash';
const PRIMARY_TIMEOUT_MS = 20_000;
const FALLBACK_TIMEOUT_MS = 45_000;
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

  // Primero el modelo principal con un límite de tiempo. Si Google está
  // saturado (tarda demasiado o responde 429/5xx), se reintenta una vez con el
  // modelo de respaldo para no dejar a nadie esperando.
  const primary = await callGemini(apiKey, GEMINI_MODEL, mimeType, data, PRIMARY_TIMEOUT_MS);
  let result = primary;
  if (primary.retryable && FALLBACK_MODEL && FALLBACK_MODEL !== GEMINI_MODEL) {
    console.warn(`Gemini ${GEMINI_MODEL} no disponible (${primary.error}); reintento con ${FALLBACK_MODEL}`);
    result = await callGemini(apiKey, FALLBACK_MODEL, mimeType, data, FALLBACK_TIMEOUT_MS);
  }

  if (result.text === undefined) {
    return json(502, { error: result.error || 'Gemini no respondió. Inténtalo de nuevo.' });
  }
  return json(200, { text: result.text, model: result.model });
}

interface GeminiResult {
  model: string;
  text?: string;
  error?: string;
  /** Saturación o tiempo agotado: tiene sentido probar otro modelo. */
  retryable?: boolean;
}

export async function callGemini(
  apiKey: string,
  model: string,
  mimeType: string,
  data: string,
  timeoutMs: number,
): Promise<GeminiResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        signal: controller.signal,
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

    if (!response.ok) {
      let detail = `Error de Gemini (${response.status}).`;
      try {
        const errorBody = (await response.json()) as { error?: { message?: string } };
        if (errorBody.error?.message) detail = errorBody.error.message;
      } catch {
        // sin detalle adicional
      }
      console.error('Gemini error', model, response.status, detail);
      if (/API key not valid|API_KEY_INVALID/.test(detail)) {
        detail = 'La clave de Gemini configurada en Vercel no es válida.';
      }
      return { model, error: detail, retryable: response.status === 429 || response.status >= 500 };
    }

    const body = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
    return { model, text };
  } catch (error) {
    const timedOut = controller.signal.aborted;
    console.error('Gemini fetch failed', model, timedOut ? 'timeout' : error);
    return {
      model,
      error: timedOut ? 'Gemini tardó demasiado en responder. Inténtalo de nuevo.' : 'No se pudo contactar con Gemini.',
      retryable: true,
    };
  } finally {
    clearTimeout(timer);
  }
}
