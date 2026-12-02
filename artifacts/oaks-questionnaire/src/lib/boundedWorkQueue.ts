/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

interface QueueJob<T> {
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export interface BoundedWorkQueue {
  run<T>(work: () => Promise<T>): Promise<T>;
  readonly activeCount: number;
  readonly queuedCount: number;
}

export function createBoundedWorkQueue(maxConcurrency: number): BoundedWorkQueue {
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError("Queue concurrency must be a positive integer.");
  }

  const pending: QueueJob<unknown>[] = [];
  let activeCount = 0;

  const drain = () => {
    while (activeCount < maxConcurrency && pending.length > 0) {
      const job = pending.shift()!;
      activeCount += 1;
      void Promise.resolve()
        .then(job.run)
        .then(job.resolve, job.reject)
        .finally(() => {
          activeCount -= 1;
          drain();
        });
    }
  };

  return {
    run<T>(work: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        pending.push({
          run: work,
          resolve: resolve as (value: unknown) => void,
          reject,
        });
        drain();
      });
    },
    get activeCount() {
      return activeCount;
    },
    get queuedCount() {
      return pending.length;
    },
  };
}
