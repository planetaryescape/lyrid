let local = 0;
let elsewhere = false;
let revision = 0;
let announce: (busy: boolean) => void = () => {};

export function onWriting(notify: typeof announce) {
  announce = notify;
}

export function writingElsewhere(busy: boolean) {
  elsewhere = busy;
  revision++;
}

export async function write<T>(run: () => Promise<T>) {
  revision++;
  if (local++ === 0) announce(true);
  try {
    return await run();
  } finally {
    revision++;
    if (--local === 0) announce(false);
  }
}

async function settled() {
  const end = Date.now() + 5000;
  while ((local || elsewhere) && Date.now() < end)
    await new Promise((resolve) => window.setTimeout(resolve, 60));
}

export async function readAfterWrites<T>(read: () => Promise<T>) {
  for (let tries = 0; ; tries++) {
    await settled();
    const before = revision;
    const result = await read();
    if (before === revision || tries === 3) return result;
  }
}
