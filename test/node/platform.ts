/** Stands in for `cloudflare:test` when the Worker's tests run on Node. */
class TestContext {
  readonly work: Promise<unknown>[] = [];

  waitUntil(work: Promise<unknown>) {
    this.work.push(work);
  }

  passThroughOnException() {}
}

export const createExecutionContext = () => new TestContext();

export const waitOnExecutionContext = ({ work }: TestContext) =>
  Promise.all(work);
