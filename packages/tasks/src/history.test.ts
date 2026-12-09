import { describe, expect, it } from "vitest";
import { visibleBranch, type BranchMessage } from "./history";

function message(
  id: string,
  role: BranchMessage["role"],
  createdAt: number,
  children: string[] = []
): BranchMessage {
  return {
    id,
    role,
    content: id,
    createdAt: new Date(createdAt),
    regenerationChildren: children.map((childId) => ({ id: childId }))
  };
}

describe("visibleBranch", () => {
  it("returns every message when none have been regenerated", () => {
    const messages = [message("u1", "USER", 1), message("a1", "ASSISTANT", 2)];
    expect(visibleBranch(messages, null).map((item) => item.id)).toEqual(["u1", "a1"]);
  });

  it("hides superseded responses that have regeneration children", () => {
    const messages = [
      message("u1", "USER", 1),
      message("a1", "ASSISTANT", 2, ["a2"]),
      message("a2", "ASSISTANT", 3)
    ];
    expect(visibleBranch(messages, null).map((item) => item.id)).toEqual(["u1", "a2"]);
  });

  it("stops history before the message being regenerated", () => {
    const messages = [
      message("u1", "USER", 1),
      message("a1", "ASSISTANT", 2),
      message("u2", "USER", 3),
      message("a2", "ASSISTANT", 4)
    ];
    expect(visibleBranch(messages, "a2").map((item) => item.id)).toEqual(["u1", "a1", "u2"]);
  });

  it("keeps the full visible branch when the target is not found", () => {
    const messages = [message("u1", "USER", 1), message("a1", "ASSISTANT", 2)];
    expect(visibleBranch(messages, "missing").map((item) => item.id)).toEqual(["u1", "a1"]);
  });
});
