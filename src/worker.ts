import { search, type Signal } from './analysis.ts'

self.onmessage = (e: MessageEvent<Signal>) => {
  self.postMessage(search(e.data))
}
