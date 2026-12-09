import { statfsSync } from 'node:fs'
import { ApiError } from '@pageflow/shared'

export class Disk {
  constructor(
    private readonly dir: string,
    private readonly minFree: number,
  ) {}
  free(): number {
    const s = statfsSync(this.dir)
    return Number(s.bavail) * Number(s.bsize)
  }
  isLow(): boolean {
    return this.free() < this.minFree
  }
  /** Uploads and responses stop before the disk is full, because SQLite needs room to keep working. */
  assertSpace(): void {
    if (this.isLow()) throw new ApiError('network', 'The server is almost out of disk space, so nothing new can be saved right now.')
  }
}
