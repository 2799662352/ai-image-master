import { processModel } from './process'
self.onmessage = async ({ data }) => {
  try {
    const result = await processModel(data.bytes, data.ratio, data.high)
    self.postMessage({ result })
  } catch (e) {
    self.postMessage({ error: String(e) })
  }
}
