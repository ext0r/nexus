import { randomUUID } from "node:crypto";
import type { SkillDraft, SkillRecord, SkillRepository, SkillVersionRecord } from "../modules/jarvis/skills.js";

export class InMemorySkillRepository implements SkillRepository {
  skills: SkillRecord[] = [];
  versions: SkillVersionRecord[] = [];

  async getSkill(userId: string, name: string) {
    return structuredClone(this.skills.find((s) => s.userId === userId && s.name === name) ?? null);
  }
  async listSkills(userId: string) {
    return structuredClone(this.skills.filter((s) => s.userId === userId).sort((a, b) => a.name.localeCompare(b.name)));
  }
  async addVersion(userId: string, name: string, description: string, draft: SkillDraft) {
    let skill = this.skills.find((s) => s.userId === userId && s.name === name);
    if (!skill) {
      skill = { id: randomUUID(), userId, name, description, activeVersionId: null, createdAt: new Date(), updatedAt: new Date() };
      this.skills.push(skill);
    }
    skill.description = description;
    const version = Math.max(0, ...this.versions.filter((v) => v.skillId === skill.id).map((v) => v.version)) + 1;
    const row: SkillVersionRecord = {
      id: randomUUID(), skillId: skill.id, userId, version, ...structuredClone(draft), createdFrom: draft.createdFrom ?? null,
      status: "draft", testJobIds: [], testReport: null, createdAt: new Date(), approvedAt: null
    };
    this.versions.push(row);
    return structuredClone(row);
  }
  async getVersion(userId: string, skillName: string, version: number) {
    const skill = this.skills.find((s) => s.userId === userId && s.name === skillName);
    return structuredClone(this.versions.find((v) => v.skillId === skill?.id && v.version === version) ?? null);
  }
  async getVersionById(id: string) {
    return structuredClone(this.versions.find((v) => v.id === id) ?? null);
  }
  async listVersions(skillId: string) {
    return structuredClone(this.versions.filter((v) => v.skillId === skillId).sort((a, b) => b.version - a.version));
  }
  async updateVersion(id: string, patch: Partial<SkillVersionRecord>) {
    Object.assign(this.versions.find((v) => v.id === id)!, structuredClone(patch));
  }
  async setActive(skillId: string, versionId: string) {
    this.skills.find((s) => s.id === skillId)!.activeVersionId = versionId;
  }
}
