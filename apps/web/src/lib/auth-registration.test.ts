import { describe, expect, it } from "vitest";
import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_LENGTH_HINT,
  registrationFailure,
  registrationPasswordIssue,
} from "./auth-registration";

describe("registration feedback", () => {
  it("rejects a short password even when browser validation misses autofill", () => {
    expect(registrationPasswordIssue("short-demo")).toEqual({
      field: "password",
      message: PASSWORD_LENGTH_HINT,
    });
    expect(
      registrationPasswordIssue("a".repeat(MIN_PASSWORD_LENGTH)),
    ).toBeNull();
    expect(registrationPasswordIssue("  a long password  ")).toBeNull();
  });

  it.each<{ mode: "owner" | "reader" }>([
    { mode: "owner" },
    { mode: "reader" },
  ])("identifies password errors for $mode registration", ({ mode }) => {
    expect(registrationFailure({ code: "PASSWORD_TOO_SHORT" }, mode)).toEqual({
      field: "password",
      message: PASSWORD_LENGTH_HINT,
    });
    expect(registrationFailure({ code: "PASSWORD_TOO_LONG" }, mode)).toEqual({
      field: "password",
      message:
        "This password is too long. Choose a shorter password and try again.",
    });
    expect(registrationFailure({ code: "INVALID_EMAIL" }, mode)).toEqual({
      field: "email",
      message: "Enter a valid email address.",
    });
  });

  it("keeps reader and owner recovery instructions distinct", () => {
    expect(registrationFailure({ status: 403 }, "reader").message).not.toBe(
      registrationFailure({ status: 403 }, "owner").message,
    );
    expect(registrationFailure({ status: 403 }, "reader").message).toContain(
      "accepting new accounts",
    );
    expect(
      registrationFailure({ code: "FORBIDDEN" }, "owner").message,
    ).toContain("bun run setup:owner");
  });

  it.each([
    {
      mode: "reader",
      message: "Couldn't create your account. Try again.",
    },
    {
      mode: "owner",
      message:
        "Couldn't create your owner account. Try again, or run bun run setup:owner for a fresh setup link.",
    },
  ] satisfies readonly {
    mode: "reader" | "owner";
    message: string;
  }[])(
    "gives $mode recovery instructions for an unknown failure",
    ({ mode, message }) => {
      expect(registrationFailure({ code: "UNKNOWN" }, mode)).toEqual({
        field: null,
        message,
      });
    },
  );

  it("sends an existing account to sign-in", () => {
    expect(
      registrationFailure({ code: "USER_ALREADY_EXISTS" }, "reader"),
    ).toEqual({
      field: "email",
      message: "This email already has an account. Sign in instead.",
    });
  });

  it("gives rate limits their own retry guidance", () => {
    expect(registrationFailure({ status: 429 }, "owner").message).toContain(
      "Wait a minute",
    );
    expect(
      registrationFailure({ code: "TOO_MANY_REQUESTS" }, "reader").message,
    ).toContain("Try again later");
  });
});
