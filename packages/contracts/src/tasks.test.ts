import { describe, expect, it } from "vitest";
import { CreateTaskInputSchema, ListTasksQuerySchema, TaskActionSchema } from "./tasks";

describe("task contracts", () => {
  it("trims the instruction and defaults priority", () => {
    expect(CreateTaskInputSchema.parse({ instruction: "  do x  " })).toMatchObject({ instruction: "do x", priority: 0 });
  });

  it("requires an instruction", () => {
    expect(CreateTaskInputSchema.safeParse({}).success).toBe(false);
  });

  it("accepts only the four task actions", () => {
    expect(TaskActionSchema.parse("pause")).toBe("pause");
    expect(TaskActionSchema.safeParse("stop").success).toBe(false);
  });

  it("coerces the list limit", () => {
    expect(ListTasksQuerySchema.parse({ limit: "10" }).limit).toBe(10);
  });
});
