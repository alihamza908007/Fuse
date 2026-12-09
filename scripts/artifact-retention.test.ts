import { describe, expect, it } from "vitest";
import { parseArgs } from "./artifact-retention";

describe("artifact retention arguments", () => {
  it("defaults to a dry run", () => {
    expect(parseArgs([])).toEqual({ confirm: false });
  });

  it("accepts --confirm", () => {
    expect(parseArgs(["--confirm"])).toEqual({ confirm: true });
  });

  it("rejects unknown flags", () => {
    expect(() => parseArgs(["--nope"])).toThrow(/unknown/i);
  });
});
