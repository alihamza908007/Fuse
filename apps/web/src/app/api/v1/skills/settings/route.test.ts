import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/extensions", () => ({
  getSkillSettings: vi.fn(),
  setSkillSettings: vi.fn()
}));
vi.mock("@fuse/database", () => ({ recordAuditEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));

import { getSkillSettings, setSkillSettings } from "@fuse/extensions";
import { recordAuditEvent } from "@fuse/database";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { GET, PATCH } from "./route";

const currentSettings = {
  roots: [{ id: "opencode", label: "OpenCode", path: "~/.opencode/skills", enabled: true }],
  autoMatchLimit: 3,
  minScore: 0.35,
  maxInstructionsChars: 6000
};

function patchRequest(body: unknown): Request {
  return new Request("http://localhost:3210/api/v1/skills/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify(body)
  });
}

describe("GET/PATCH /api/v1/skills/settings", () => {
  beforeEach(() => {
    vi.mocked(getSkillSettings).mockReset().mockResolvedValue(currentSettings as never);
    vi.mocked(setSkillSettings).mockReset().mockResolvedValue(undefined);
    vi.mocked(recordAuditEvent).mockReset().mockResolvedValue(undefined);
    vi.mocked(enqueueExtensionsJob).mockReset().mockResolvedValue("job-1");
    vi.mocked(getBoss).mockReset().mockResolvedValue({ send: vi.fn() } as never);
  });

  it("returns the stored settings", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.settings).toEqual(currentSettings);
  });

  it("audits the update and enqueues discovery when roots change", async () => {
    const updated = { ...currentSettings, roots: [{ id: "opencode", label: "OpenCode", path: "~/.opencode/skills", enabled: false }] };
    const response = await PATCH(patchRequest(updated));
    expect(response.status).toBe(200);
    expect(setSkillSettings).toHaveBeenCalledWith(updated);
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "skill_settings_updated",
      targetType: "skill_settings",
      targetId: "extensions.skills"
    }));
    expect(enqueueExtensionsJob).toHaveBeenCalledWith(expect.anything(), { kind: "skills_discover" });
  });

  it("does not enqueue discovery when roots are unchanged", async () => {
    const response = await PATCH(patchRequest(currentSettings));
    expect(response.status).toBe(200);
    expect(enqueueExtensionsJob).not.toHaveBeenCalled();
  });

  it("returns 422 for an invalid settings body", async () => {
    const response = await PATCH(patchRequest({ roots: "nope" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: { code: "INVALID_SETTINGS", message: "Invalid skill settings." } });
  });

  it("returns a sanitized 503 when saving fails", async () => {
    vi.mocked(setSkillSettings).mockRejectedValue(new Error("db down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await PATCH(patchRequest(currentSettings));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "SETTINGS_UNAVAILABLE", message: "Skill settings could not be saved." } });
    expect(logged).toHaveBeenCalled();
  });
});
