/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const PASSWORD = "fixture-only-password-1234";
const HASH_FROM_DEFAULT_RUNTIME =
  "55d2d6fb84d4aae3fac8dbd1efce5d43:cef871595e8b33b352139d78276c1bf457ebe31ee25088b0d38b765a144d34661c210631253f8e9facdec085a0164b86ce53522e1e0882bc23842dab874a7c5d";

it("accepts a password stored before hashing moved to Node", async () => {
  const t = convexTest(schema, modules);
  const verify = (password: string) =>
    t.action(internal.actions.passwords.verify, {
      hash: HASH_FROM_DEFAULT_RUNTIME,
      password,
    });
  expect(await verify(PASSWORD)).toBe(true);
  expect(await verify(`${PASSWORD}5`)).toBe(false);
});

it("accepts a password that it stored itself, with a new salt each time", async () => {
  const t = convexTest(schema, modules);
  const store = () =>
    t.action(internal.actions.passwords.hash, { password: PASSWORD });
  const [first, second] = [await store(), await store()];
  expect(first).not.toBe(second);
  expect(
    await t.action(internal.actions.passwords.verify, {
      hash: first,
      password: PASSWORD,
    }),
  ).toBe(true);
});
