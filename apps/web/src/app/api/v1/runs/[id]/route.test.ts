import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { agentRun: { findUnique: vi.fn(), updateMany: vi.fn() } } }));

import { db } from "@fuse/database";
import { DELETE } from "./route";

function stopRequest(): Request {
  return new Request("http://localhost:3210/api/v1/runs/run-1", {
    method: "DELETE",
    headers: { origin: "http://localhost:3210" }
  });
}

describe("DELETE /api/v1/runs/[id]", () => {
  beforeEach(() => {
    vi.mocked(db.agentRun.updateMany).mockReset();
  });

  it("cancels a queued run immediately without waiting for a worker", async () => {
    vi.mocked(db.agentRun.updateMany).mockResolvedValueOnce({ count: 1 } as never);

    const response = await DELETE(stopRequest(), { params: Promise.resolve({ id: "run-1" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(db.agentRun.updateMany).toHaveBeenCalledTimes(1);
    expect(db.agentRun.updateMany).toHaveBeenCalledWith({
      where: { id: "run-1", status: "QUEUED" },
      data: { status: "CANCELLED", cancelRequested: true, completedAt: expect.any(Date) }
    });
  });

  it("flags a running run for cancellation by the worker", async () => {
    vi.mocked(db.agentRun.updateMany)
      .mockResolvedValueOnce({ count: 0 } as never)
      .mockResolvedValueOnce({ count: 1 } as never);

    const response = await DELETE(stopRequest(), { params: Promise.resolve({ id: "run-1" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(db.agentRun.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "run-1", status: "QUEUED" },
      data: { status: "CANCELLED", cancelRequested: true, completedAt: expect.any(Date) }
    });
    expect(db.agentRun.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "run-1", status: "RUNNING" },
      data: { cancelRequested: true }
    });
  });

  it("reports ok false when the run is already terminal", async () => {
    vi.mocked(db.agentRun.updateMany)
      .mockResolvedValueOnce({ count: 0 } as never)
      .mockResolvedValueOnce({ count: 0 } as never);

    const response = await DELETE(stopRequest(), { params: Promise.resolve({ id: "run-1" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: false });
  });
});
