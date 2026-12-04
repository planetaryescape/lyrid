import {
  articleSchema,
  extractedSchema,
  httpUrlSchema,
  parseReaderOrigin,
  safeReadUrl,
} from "@marginalia/capture/contract";
import {
  beginAttempt,
  deliver,
  eligible,
  enqueue,
  finishAttempt,
  itemsSchema,
  MAX_ATTEMPTS,
} from "@marginalia/capture/outbox";
import { z } from "zod";

const configSchema = z.strictObject({
  origin: z.string().refine((value) => parseReaderOrigin(value) === value),
  token: z
    .string()
    .regex(/^mrg_[A-Za-z0-9_-]+$/)
    .max(512),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
});
const stateSchema = z.strictObject({
  version: z.literal(1),
  config: configSchema.nullable(),
  items: itemsSchema,
  authBlocked: z.boolean(),
  blockedUntil: z.number().nonnegative(),
});
type State = z.infer<typeof stateSchema>;

const commandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("status") }),
  z.strictObject({
    type: z.literal("configure"),
    origin: z.string(),
    token: z.string(),
  }),
  z.strictObject({
    type: z.literal("enqueue"),
    page: extractedSchema,
    binding: z.string(),
  }),
  z.strictObject({ type: z.literal("retry"), id: z.string() }),
  z.strictObject({ type: z.literal("remove"), id: z.string() }),
  z.strictObject({ type: z.literal("clear") }),
  z.strictObject({ type: z.literal("disconnect") }),
  z.strictObject({ type: z.literal("pump") }),
]);

export const viewSchema = z.strictObject({
  origin: z.string(),
  binding: z.string(),
  authBlocked: z.boolean(),
  items: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      readUrl: httpUrlSchema.nullable(),
      canRetry: z.boolean(),
    }),
  ),
});
export const replySchema = z.strictObject({
  ok: z.boolean(),
  message: z.string(),
  view: viewSchema.optional(),
});
type Reply = z.infer<typeof replySchema>;

export interface Dependencies {
  read(): Promise<unknown>;
  write(state: unknown): Promise<void>;
  hasPermission(origin: string): Promise<boolean>;
  transport: typeof fetch;
  now(): number;
  id(): string;
  fingerprint(value: string): Promise<string>;
}

export class Controller {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Dependencies) {}

  execute(input: unknown): Promise<Reply> {
    const work = this.tail.then(() => this.run(input));
    this.tail = work.catch(() => undefined);
    return work;
  }

  private async run(input: unknown): Promise<Reply> {
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success)
      return { ok: false, message: "Invalid extension command." };
    try {
      const raw = await this.deps.read();
      let state: State;
      if (raw === undefined) {
        state = {
          version: 1,
          config: null,
          items: [],
          authBlocked: false,
          blockedUntil: 0,
        };
      } else {
        const stored = stateSchema.safeParse(raw);
        if (!stored.success) {
          return {
            ok: false,
            message:
              "Local storage is unreadable. No captures were changed. Export or inspect extension storage before resetting it.",
          };
        }
        state = stored.data;
        if (
          state.config &&
          state.config.binding !==
            (await this.deps.fingerprint(
              `${state.config.origin}\n${state.config.token}`,
            ))
        ) {
          return {
            ok: false,
            message:
              "Stored credentials do not match their capture binding. No captures were changed.",
          };
        }
      }
      const command = parsed.data;
      let message = "";
      switch (command.type) {
        case "status":
          break;
        case "configure": {
          const origin = parseReaderOrigin(command.origin);
          const token = command.token.trim();
          if (
            !origin ||
            !/^mrg_[A-Za-z0-9_-]+$/.test(token) ||
            token.length > 512
          ) {
            return {
              ok: false,
              message:
                "Use an HTTPS reader origin and a personal mrg_ token. No paths or credentials in the URL.",
            };
          }
          if (!(await this.deps.hasPermission(origin))) {
            return {
              ok: false,
              message: "Allow access to this reader origin first.",
            };
          }
          const binding = await this.deps.fingerprint(`${origin}\n${token}`);
          state.config = { origin, token, binding };
          state.authBlocked = false;
          message =
            "Settings saved. Older captures remain bound to their original credentials.";
          break;
        }
        case "enqueue": {
          if (!state.config || state.config.binding !== command.binding) {
            return {
              ok: false,
              message:
                "Settings changed during extraction. Capture again for the intended reader.",
            };
          }
          const article = articleSchema.safeParse({
            ...command.page,
            externalId: `marginalia:chromium:${this.deps.id()}`,
          });
          if (!article.success) {
            return {
              ok: false,
              message: "Extracted article exceeds the 2 MB request limit.",
            };
          }
          const next = enqueue(state.items, article.data, command.binding);
          if (!next.ok) {
            return {
              ok: false,
              message:
                "Outbox full (20 items or 6 MB). Remove items before capturing again. This page was not queued.",
            };
          }
          state.items = next.items;
          message = "Queued locally. Not yet saved to the reader.";
          break;
        }
        case "retry":
          state.items = state.items.map((item) => {
            if (
              item.kind !== "pending" ||
              item.article.externalId !== command.id
            )
              return item;
            if (item.binding !== state.config?.binding) return item;
            return { ...item, attempts: 0, problem: "none", nextAt: 0 };
          });
          message = "Retry requested with the original payload and identity.";
          break;
        case "remove":
          state.items = state.items.filter(
            (item) =>
              (item.kind === "pending"
                ? item.article.externalId
                : item.externalId) !== command.id,
          );
          message =
            "Local item removed. This does not delete a server article.";
          break;
        case "clear":
          state.items = [];
          message = "Local captures cleared. Server articles are unchanged.";
          break;
        case "disconnect":
          state.config = null;
          state.authBlocked = false;
          message =
            "Token removed. Pending captures remain local and cannot send without the original credentials.";
          break;
        case "pump": {
          const config = state.config;
          if (
            !config ||
            state.authBlocked ||
            state.blockedUntil > this.deps.now()
          )
            break;
          if (!(await this.deps.hasPermission(config.origin))) break;
          const index = state.items.findIndex((item) =>
            eligible(item, config.binding, this.deps.now()),
          );
          const item = state.items[index];
          if (!item || item.kind !== "pending") break;
          const attempt = beginAttempt(item, this.deps.now());
          state.items[index] = attempt;
          await this.deps.write(state);
          const result = await deliver(
            attempt,
            config,
            this.deps.transport,
            this.deps.now(),
            {
              signal: AbortSignal.timeout(20_000),
            },
          );
          state.items[index] = finishAttempt(attempt, result);
          if (result.kind === "blocked" && result.problem === "auth")
            state.authBlocked = true;
          if (result.kind === "retry" && result.problem === "rate")
            state.blockedUntil = result.nextAt;
          break;
        }
      }
      if (command.type !== "status") await this.deps.write(state);
      return { ok: true, message, view: this.view(state) };
    } catch {
      return {
        ok: false,
        message:
          "Extension storage or permission operation failed. No success was confirmed. Reopen to inspect retained captures.",
      };
    }
  }

  private view(state: State): z.infer<typeof viewSchema> {
    return {
      origin: state.config?.origin ?? "",
      binding: state.config?.binding ?? "",
      authBlocked: state.authBlocked,
      items: state.items.map((item) => {
        if (item.kind === "saved") {
          const current = item.binding === state.config?.binding;
          return {
            id: item.externalId,
            title: item.title,
            status: "Saved to reader. AI processing may still be pending.",
            readUrl:
              current && state.config
                ? safeReadUrl(item.receipt, state.config.origin)
                : null,
            canRetry: false,
          };
        }
        let status = "Queued locally, waiting to send.";
        if (item.binding !== state.config?.binding)
          status =
            "Paused: restore original reader and token, or remove this capture.";
        else if (state.authBlocked)
          status =
            "Authorization refused. Check or replace the token in settings. Replacing it will not rebind old captures.";
        else if (item.problem === "auth")
          status =
            "Authorization refused. Save valid original credentials, then retry.";
        else if (item.problem === "rejected")
          status =
            "Reader refused this request. Check reader/API compatibility before retrying.";
        else if (item.problem === "response")
          status =
            "Unrecognized reader response. May already be saved; retry preserves identity.";
        else if (item.attempts >= MAX_ATTEMPTS)
          status =
            "Automatic retries exhausted. Capture retained. Retry manually or remove.";
        else if (item.problem === "rate" || item.problem === "network")
          status = `Queued locally. Retry after ${new Date(item.nextAt).toLocaleString()}.`;
        return {
          id: item.article.externalId,
          title: item.article.title,
          status,
          readUrl: null,
          canRetry:
            item.binding === state.config?.binding && !state.authBlocked,
        };
      }),
    };
  }
}
