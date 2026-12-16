import { expect, it, vi } from "vitest";
import { confirmedSignOut, readingClient } from "./ios-reader";

it("reads and writes only for the connected account", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn().mockResolvedValue("note"),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "mutation", "userNotes:create", { contentPlain: "A note" }),
  ).resolves.toBe("note");
  await expect(
    send("other", "mutation", "userNotes:create", {}),
  ).rejects.toThrow("Account changed");
  await expect(
    send("me", "mutation", "readerBootstrap:get", {}),
  ).rejects.toThrow();
  expect(client.mutation).toHaveBeenCalledTimes(1);
});

it("can attach reviewed article text to a saved link for the current account", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn().mockResolvedValue(null),
  };
  const send = readingClient(client, () => true);
  const text = { articleId: "a1", title: "Book", text: "The opening." };
  await expect(
    send("me", "mutation", "articleExtraction:saveText", text),
  ).resolves.toBeNull();
  await expect(
    send("other", "mutation", "articleExtraction:saveText", text),
  ).rejects.toThrow("Account changed");
  expect(client.mutation).toHaveBeenCalledTimes(1);
});

it("drops a queued write when the reader signs out", async () => {
  let active = true;
  const client = {
    action: vi.fn(),
    query: vi.fn().mockImplementation(async () => {
      active = false;
      return "me";
    }),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => active);
  await expect(send("me", "mutation", "impressions:save", {})).rejects.toThrow(
    "Account changed",
  );
  expect(client.mutation).not.toHaveBeenCalled();
});

it("saves a link through the account action and rejects other actions", async () => {
  const client = {
    action: vi.fn().mockResolvedValue({ articleId: "tea" }),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "action", "actions/addArticleByUrl:add", {
      url: "https://example.org/tea",
    }),
  ).resolves.toEqual({ articleId: "tea" });
  await expect(send("me", "action", "articles:restore", {})).rejects.toThrow();
  expect(client.action).toHaveBeenCalledTimes(1);
});

it("keeps ChatGPT plan sign-in and tokens off the iOS bridge", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  for (const path of [
    "chatgpt:start",
    "chatgpt:complete",
    "chatgpt:disconnect",
  ])
    await expect(send("me", "action", path, {})).rejects.toThrow(
      "Unknown reading request",
    );
  for (const path of ["chatgpt:connection", "chatgpt:routingConnection"])
    await expect(send("me", "query", path, {})).rejects.toThrow(
      "Unknown reading request",
    );
  expect(client.action).not.toHaveBeenCalled();
});

it("gives the reader the server's reason when no answer can be made", async () => {
  const companion = await import("./companion");
  const stream = vi
    .spyOn(companion, "streamFromConvex")
    .mockRejectedValue(
      new companion.ReaderRequestError("Add a provider key.", "no_provider"),
    );
  try {
    const client = {
      action: vi.fn(),
      query: vi.fn().mockResolvedValue("me"),
      mutation: vi.fn(),
    };
    await expect(
      readingClient(client, () => true)("me", "action", "companion:respond", {
        mode: "ask",
      }),
    ).rejects.toMatchObject({ data: "Add a provider key." });
  } finally {
    stream.mockRestore();
  }
});

it("names the model beside its id without sending embeddings", async () => {
  const row = { _id: "a", model: "openrouter:google/gemini-4-neon" };
  const client = {
    action: vi.fn(),
    query: vi
      .fn()
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce([{ ...row, embedding: [1] }])
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce(row),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  const expected = { ...row, modelName: "Gemini 4 Neon" };
  await expect(
    send("me", "query", "companionThreads:listByArticle", {}),
  ).resolves.toEqual([expected]);
  await expect(
    send("me", "query", "summaries:getByArticle", {}),
  ).resolves.toEqual(expected);
});

it("keeps downloads visible while offline or refreshing the account", () => {
  expect(confirmedSignOut(true, false, null)).toBe(false);
  expect(confirmedSignOut(false, true, null)).toBe(false);
  expect(confirmedSignOut(false, false, { status: 503 })).toBe(false);
  expect(confirmedSignOut(false, false, { status: 401 })).toBe(true);
  expect(confirmedSignOut(false, false, null)).toBe(true);
});

it("drops a timed out request that was still checking the account", async () => {
  const controller = new AbortController();
  const client = {
    action: vi.fn(),
    query: vi.fn().mockImplementation(async () => {
      controller.abort();
      return "me";
    }),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "mutation", "savedArticles:save", {}, controller.signal),
  ).rejects.toThrow();
  expect(client.mutation).not.toHaveBeenCalled();
});

it("preserves binary speech clips across the WebKit JSON boundary", async () => {
  const bytes = Uint8Array.from({ length: 20001 }, (_, i) => i % 256);
  const client = {
    action: vi.fn().mockResolvedValue(bytes.buffer),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  expect(await send("me", "action", "speech:clip", {})).toBe(
    Buffer.from(bytes).toString("base64"),
  );
  expect(await send("me", "action", "speech:sample", { voice: "test" })).toBe(
    Buffer.from(bytes).toString("base64"),
  );
  await expect(
    send("me", "action", "speechConnections:connect", {}),
  ).rejects.toThrow("Update Marginalia");
  expect(client.action).toHaveBeenCalledTimes(2);
  expect(
    await send("me", "action", "speechConnections:connect", {
      allowProcessing: true,
    }),
  ).toBe(Buffer.from(bytes).toString("base64"));
  await expect(send("me", "query", "speech:sample", {})).rejects.toThrow();
  await expect(send("me", "query", "speech:clip", {})).rejects.toThrow();
  await expect(send("me", "query", "bible:preferences", {})).resolves.toBe(
    "me",
  );
});

it("allows on-device reading if the browser cannot load the question tools", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(
    client,
    () => true,
    async () => {
      throw new TypeError("Network disconnected while loading the reader");
    },
  );
  await expect(
    send("me", "action", "companion:respond", {
      mode: "define",
      includeModel: true,
    }),
  ).resolves.toEqual({ text: "", unavailable: true });
  await expect(
    send("me", "action", "library:ask", { includeModel: true }),
  ).rejects.toThrow();
  await expect(send("me", "action", "companion:respond", {})).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(
    send(
      "me",
      "action",
      "companion:respond",
      { includeModel: true },
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(client.action).not.toHaveBeenCalled();
});

it("offers a local answer on pre-answer transport failures, never after text or an account change", async () => {
  const companion = await import("./companion");
  const stream = vi.spyOn(companion, "streamFromConvex");
  const unavailable = { text: "", unavailable: true };
  const client = {
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
    action: vi.fn(),
  };
  let active = true;
  const send = readingClient(client, () => active);
  const ask = (signal?: AbortSignal) =>
    send(
      "me",
      "action",
      "companion:respond",
      { includeModel: true, mode: "ask" },
      signal,
    );
  try {
    client.query.mockRejectedValueOnce(new TypeError("Offline"));
    await expect(ask()).resolves.toEqual(unavailable);
    expect(stream).not.toHaveBeenCalled();
    stream.mockRejectedValueOnce(
      new companion.ReaderRequestError(
        "Configure ChatGPT",
        "chatgpt_configuration",
      ),
    );
    await expect(ask()).resolves.toEqual(unavailable);
    stream.mockImplementationOnce(async (_url, _data, handlers) => {
      handlers.onText("Half");
      throw new TypeError("Disconnected");
    });
    await expect(ask()).rejects.toThrow("Disconnected");
    client.query.mockResolvedValueOnce("other");
    await expect(ask()).rejects.toThrow("Account changed");
    const controller = new AbortController();
    controller.abort();
    await expect(ask(controller.signal)).rejects.toThrow();
    stream.mockImplementationOnce(async () => {
      active = false;
      throw new TypeError("Offline");
    });
    await expect(ask()).rejects.toThrow("Offline");
  } finally {
    stream.mockRestore();
  }
});

it("returns account answers only to the active reader", async () => {
  const companion = await import("./companion");
  const stream = vi
    .spyOn(companion, "streamFromConvex")
    .mockImplementation(async (_path, _body, handlers) => {
      handlers.onModel("openrouter:google/gemini-4-neon");
      handlers.onText("One ");
      handlers.onText("thought.");
    });
  try {
    const client = {
      action: vi.fn(),
      query: vi.fn().mockResolvedValue("me"),
      mutation: vi.fn(),
    };
    const send = readingClient(client, () => true);
    await expect(
      send("me", "action", "companion:respond", { mode: "define" }),
    ).resolves.toBe("One thought.");
    const progress = vi.fn();
    await send(
      "me",
      "action",
      "companion:respond",
      { mode: "define" },
      undefined,
      progress,
    );
    expect(progress.mock.calls).toEqual([
      [
        {
          model: "openrouter:google/gemini-4-neon",
          modelName: "Gemini 4 Neon",
        },
      ],
      [{ text: "One " }],
      [{ text: "thought." }],
    ]);
    client.query.mockResolvedValueOnce("me").mockResolvedValueOnce("changed");
    await expect(
      send("me", "action", "companion:respond", { mode: "ask" }),
    ).rejects.toThrow("Account changed");
    expect(client.action).not.toHaveBeenCalled();
  } finally {
    stream.mockRestore();
  }
});

it("uses topic search for the native Library and handles cancellation", async () => {
  const topics = await import("./topic-search-request");
  const find = vi
    .spyOn(topics, "postTopicSearch")
    .mockResolvedValue({ matches: [], more: false });
  try {
    const client = {
      action: vi.fn(),
      query: vi.fn().mockResolvedValue("me"),
      mutation: vi.fn(),
    };
    const send = readingClient(client, () => true);
    const controller = new AbortController();
    await send(
      "me",
      "action",
      "library:find",
      { question: "Tea" },
      controller.signal,
    );
    const transport = find.mock.calls[0]?.[3];
    expect(find).toHaveBeenCalledWith(
      "find",
      "Tea",
      controller.signal,
      expect.any(Object),
    );
    client.query.mockResolvedValueOnce("changed");
    await expect(transport?.fetch("/api/library/find")).rejects.toThrow(
      "Account changed",
    );
    controller.abort();
    await expect(
      send(
        "me",
        "action",
        "library:find",
        { question: "Tea" },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(find).toHaveBeenCalledTimes(1);
  } finally {
    find.mockRestore();
  }
});

it("asks why each article fits and passes on a refusal the reader can act on", async () => {
  const search = await import("./topic-search-request");
  const post = vi.spyOn(search, "postTopicSearch");
  try {
    const client = {
      action: vi.fn(),
      query: vi.fn().mockResolvedValue("me"),
      mutation: vi.fn(),
    };
    const send = readingClient(client, () => true);
    const found = { matches: [{ articleId: "a", reason: "About tea." }] };
    post.mockResolvedValueOnce(found);
    await expect(
      send("me", "action", "library:search", { question: "Tea" }),
    ).resolves.toEqual(found);
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual(["search", "Tea"]);
    post.mockRejectedValueOnce(
      Response.json(
        { error: "Add a key in Account.", code: "provider_key_missing" },
        { status: 409 },
      ),
    );
    await expect(
      send("me", "action", "library:find", { question: "Tea" }),
    ).rejects.toMatchObject({ data: "Add a key in Account." });
    post.mockRejectedValueOnce(new Response("Broken", { status: 500 }));
    await expect(
      send("me", "action", "library:find", { question: "Tea" }),
    ).rejects.not.toHaveProperty("data");
  } finally {
    post.mockRestore();
  }
});

it("asks the library with its earlier turns and passes on a refusal the reader can act on", async () => {
  const companion = await import("./companion");
  const stream = vi.spyOn(companion, "streamFromConvex");
  try {
    const client = {
      action: vi.fn(),
      query: vi.fn().mockResolvedValue("me"),
      mutation: vi.fn(),
    };
    const send = readingClient(client, () => true);
    const history = [
      { role: "user", content: "Tea?" },
      { role: "assistant", content: "Two pieces." },
    ];
    stream.mockImplementationOnce(async (_path, _body, handlers) => {
      handlers.onText("Read [Tea](/read/");
      handlers.onText("tea1).");
    });
    await expect(
      send("me", "action", "library:ask", {
        question: "Which first?",
        history,
      }),
    ).resolves.toEqual({ text: "Read [Tea](/read/tea1)." });
    expect(stream.mock.calls[0]?.[0]).toBe("/api/library");
    expect(stream.mock.calls[0]?.[1]).toEqual({
      question: "Which first?",
      history,
    });
    stream.mockRejectedValueOnce(
      new companion.ReaderRequestError("Add a provider key.", "no_provider"),
    );
    await expect(
      send("me", "action", "library:ask", { question: "Tea?", history: [] }),
    ).resolves.toEqual({ problem: "Add a provider key." });
    stream.mockRejectedValueOnce(
      new companion.ReaderRequestError("Request failed (500)"),
    );
    await expect(
      send("me", "action", "library:ask", { question: "Tea?", history: [] }),
    ).rejects.toThrow("Request failed (500)");
  } finally {
    stream.mockRestore();
  }
});

it("lets the phone upload a book and follow its import", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn().mockResolvedValue("https://upload.example"),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "mutation", "documentImports:generateUploadUrl", {
      sha256: "a".repeat(64),
      size: 4,
      format: "epub",
    }),
  ).resolves.toBe("https://upload.example");
  await expect(send("me", "query", "documentImports:latest", {})).resolves.toBe(
    "me",
  );
  await expect(
    send("me", "mutation", "documentImports:fail", {}),
  ).rejects.toThrow("Unknown reading request");
});

it("runs read-only queries in parallel with identity check and still blocks account mismatch", async () => {
  let resolveIdentity: (value: string) => void = () => {};
  let resolveGraph: (value: { centre: string }) => void = () => {};
  const client = {
    action: vi.fn(),
    mutation: vi.fn(),
    query: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveIdentity = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ centre: string }>((resolve) => {
            resolveGraph = resolve;
          }),
      ),
  };
  const send = readingClient(client, () => true);
  const pending = send("me", "query", "ideaGraph:graph", {});
  expect(client.query).toHaveBeenCalledTimes(2);
  resolveGraph({ centre: "note:a" });
  resolveIdentity("me");
  await expect(pending).resolves.toEqual({ centre: "note:a" });

  const mismatchClient = {
    action: vi.fn(),
    mutation: vi.fn(),
    query: vi
      .fn()
      .mockResolvedValueOnce("other")
      .mockResolvedValueOnce({ centre: "secret" }),
  };
  await expect(
    readingClient(mismatchClient, () => true)(
      "me",
      "query",
      "ideaGraph:graph",
      {},
    ),
  ).rejects.toThrow("Account changed");
});

it("runs read-only ideaNeighbours:warm in parallel with identity check and blocks mismatch", async () => {
  let resolveIdentity: (value: string) => void = () => {};
  let resolveWarm: (value: unknown[]) => void = () => {};
  const client = {
    query: vi.fn().mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveIdentity = resolve;
        }),
    ),
    action: vi.fn().mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveWarm = resolve;
        }),
    ),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  const pending = send("me", "action", "actions/ideaNeighbours:warm", {
    targets: [{ key: "note:a" }],
  });
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(client.action).toHaveBeenCalledTimes(1);
  resolveWarm([{ key: "note:a" }]);
  resolveIdentity("me");
  await expect(pending).resolves.toEqual([{ key: "note:a" }]);

  const mismatch = {
    query: vi.fn().mockResolvedValueOnce("other"),
    action: vi.fn().mockResolvedValueOnce([{ key: "secret" }]),
    mutation: vi.fn(),
  };
  await expect(
    readingClient(mismatch, () => true)(
      "me",
      "action",
      "actions/ideaNeighbours:warm",
      { targets: [{ key: "note:a" }] },
    ),
  ).rejects.toThrow("Account changed");
});

it("rejects read-only action results when aborted while awaiting request", async () => {
  const controller = new AbortController();
  let resolveWarm: (value: unknown[]) => void = () => {};
  const client = {
    query: vi.fn().mockResolvedValueOnce("me"),
    action: vi.fn().mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveWarm = resolve;
        }),
    ),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  const pending = send(
    "me",
    "action",
    "actions/ideaNeighbours:warm",
    { targets: [{ key: "note:a" }] },
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();
  resolveWarm([{ key: "note:a" }]);
  await expect(pending).rejects.toThrow();
});
