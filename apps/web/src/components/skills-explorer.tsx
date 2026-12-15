"use client";

import { useCallback, useEffect, useState } from "react";

type Skill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  source: string;
  version: string | null;
  enabled: boolean;
};

type Usage = { id: string; skillId: string; runId: string; taskId: string | null; matchedBy: string; outcome: string; createdAt: string };

export default function SkillsExplorer() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [usages, setUsages] = useState<Record<string, Usage[]>>({});
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/skills", { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { skills: Skill[] };
      setSkills(body.skills ?? []);
      for (const skill of body.skills ?? []) {
        const usageResponse = await fetch(`/api/v1/skills/${skill.id}/usage`, { cache: "no-store" });
        if (usageResponse.ok) {
          const usageBody = (await usageResponse.json()) as { usages: Usage[] };
          setUsages((current) => ({ ...current, [skill.id]: usageBody.usages ?? [] }));
        }
      }
    } catch {
      setError("Failed to load skills.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggle = async (skill: Skill) => {
    setNotice("");
    const response = await fetch(`/api/v1/skills/${skill.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !skill.enabled })
    });
    if (!response.ok) {
      setError("Failed to update skill.");
      return;
    }
    setNotice(`Enable/disable request for ${skill.slug} accepted; the worker applies it.`);
    await refresh();
  };

  return (
    <div className="p-4">
      <h1 className="text-xl font-semibold">Skills</h1>
      <p className="text-sm text-gray-500">Third-party skill text is untrusted reference material and cannot grant tools.</p>
      {notice ? <p className="text-sm">{notice}</p> : null}
      {error ? <p className="text-sm text-red-500">{error}</p> : null}
      <ul>
        {skills.map((skill) => (
          <li key={skill.slug} className="border p-2">
            <span>{skill.name}</span>{" "}
            <span className="text-sm">({skill.source})</span>
            <button className="ml-2" onClick={() => void toggle(skill)}>
              {skill.enabled ? "Disable" : "Enable"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
