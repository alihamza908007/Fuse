import * as z from "zod";

export const MemoryDreamJobSchema = z.object({ dreamRunId: z.string().min(1).max(100) });

export type MemoryDreamJobData = z.infer<typeof MemoryDreamJobSchema>;
