import { z } from "zod";

export const ModelRoleSchema = z.object({
  role: z.enum(["primary", "fast", "creative", "analysis"]),
  requiredCapabilities: z.array(z.string()),
});

export type ModelRole = z.infer<typeof ModelRoleSchema>;

export async function GET() {
  const roles: ModelRole[] = [
    {
      role: "primary",
      requiredCapabilities: ["chat", "embedding", "context"],
    },
    {
      role: "fast",
      requiredCapabilities: ["chat", "low_latency"],
    },
    {
      role: "creative",
      requiredCapabilities: ["chat", "creative_writing"],
    },
    {
      role: "analysis",
      requiredCapabilities: ["chat", "analysis", "reasoning"],
    },
  ];

  return new Response(JSON.stringify(roles), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}