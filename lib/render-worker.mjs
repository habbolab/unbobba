import { parentPort, workerData } from 'node:worker_threads';
import { renderUnit } from './render.mjs';

for (const { index, text } of workerData.units) {
  try {
    parentPort.postMessage({ index, ...(await renderUnit(text, workerData.maps)) });
  } catch (error) {
    parentPort.postMessage({ index, error: `${error.message}` });
  }
}
