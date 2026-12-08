import { parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import * as ort from 'onnxruntime-web';
import sharp from 'sharp';
import characters from '../../core/transport/text-captcha-model/characters.json' with { type: 'json' };

// The tracker's pictures: four small letters or digits on a 200x50 JPEG, crossed by a line that
// starts in a hook at the left edge.
const WIDTH = 200;
const HEIGHT = 50;
// The hook takes the first thirty columns, left of every character, and the model reads it as a
// character of its own. The rest keeps its proportions, as ddddocr feeds the model.
const CROP = { left: 30, top: 0, width: 170, height: 50 };
const CLASSES = 8210;
const INPUT_HEIGHT = 64;
const INPUT_WIDTH = Math.round(CROP.width * INPUT_HEIGHT / CROP.height);
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
let session;

// The model's labels for the blank and each small letter or digit; a capital counts as its small letter.
const GROUPS = (() => {
  const groups = new Map();
  for (const [index, character] of Object.entries(characters)) {
    const key = character.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), Number(index)]);
  }
  return [...groups];
})();

/** The model's CTC steps read as small letters and digits, each step's likeliest label among them. */
export function decodeJiayouLogits(data, dims) {
  if (dims.length !== 3 || dims[0] < 1 || dims[0] > 64 || dims[1] !== 1 || dims[2] !== CLASSES || data.length !== dims[0] * CLASSES) {
    throw new Error('JiaYou OCR returned an invalid tensor');
  }
  let previous = null, answer = '';
  for (let step = 0; step < dims[0]; step++) {
    const row = data.subarray(step * CLASSES, (step + 1) * CLASSES);
    let top = -Infinity;
    for (const value of row) {
      if (!Number.isFinite(value)) throw new Error('JiaYou OCR returned an invalid score');
      if (value > top) top = value;
    }
    let best = null, weight = -1;
    for (const [label, indexes] of GROUPS) {
      let sum = 0;
      for (const index of indexes) sum += Math.exp(row[index] - top);
      if (sum > weight) { weight = sum; best = label; }
    }
    if (best !== previous && best !== '') answer += best;
    previous = best;
  }
  return answer;
}

async function read(bytes, median) {
  let image = sharp(bytes, { limitInputPixels: WIDTH * HEIGHT, pages: 1, failOn: 'warning' }).flatten({ background: '#ffffff' })
    .greyscale().extract(CROP);
  if (median) image = image.median(median);
  // The crop is drawn before resizing, so the model sees the cropped picture stretched to its height.
  const cropped = await image.png().toBuffer();
  const pixels = await sharp(cropped).resize(INPUT_WIDTH, INPUT_HEIGHT, { fit: 'fill' }).greyscale().raw().toBuffer();
  if (pixels.length !== INPUT_WIDTH * INPUT_HEIGHT) throw new Error('inference-failed');
  if (!session) {
    const model = await readFile(new URL('../../core/transport/text-captcha-model/captcha.onnx', import.meta.url));
    session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
  }
  const input = new ort.Tensor('float32', Float32Array.from(pixels, (value) => value / 127.5 - 1), [1, 1, INPUT_HEIGHT, INPUT_WIDTH]);
  const output = (await session.run({ input1: input }))['387'];
  if (!output || output.type !== 'float32') throw new Error('JiaYou OCR returned an invalid output');
  return decodeJiayouLogits(output.data, output.dims);
}

async function solve(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 20_000) throw new Error('unsupported-image');
  const metadata = await sharp(bytes, { limitInputPixels: WIDTH * HEIGHT, pages: 1, failOn: 'warning' }).metadata()
    .catch(() => { throw new Error('unsupported-image'); });
  if (metadata.format !== 'jpeg' || metadata.width !== WIDTH || metadata.height !== HEIGHT || (metadata.pages ?? 1) !== 1) throw new Error('unsupported-image');
  const answer = await read(bytes, 0);
  if (answer.length === 4) return answer;
  // A reading of another length is wrong: a median filter, which drops the line's thin strokes, reads some of those.
  const filtered = await read(bytes, 3);
  return filtered.length === 4 ? filtered : answer;
}

parentPort?.on('message', async ({ id, bytes }) => {
  try {
    parentPort.postMessage({ id, answer: await solve(bytes) });
  } catch (error) {
    parentPort.postMessage({ id, error: error?.message === 'unsupported-image' ? 'unsupported-image' : 'inference-failed' });
  }
});
