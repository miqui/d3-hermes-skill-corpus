export type SkillRecord = {
  id: string;
  slug: string;
  name: string;
  folderName: string;
  categoryPath: string[];
  path: string;
  skillFile: string;
  description: string;
  author: string;
  version: string;
  tags: string[];
  relatedSkills: string[];
  relatedSkillIds?: Array<string | null>;
  summary: string;
  bodyMarkdown?: string;
  modifiedAt: string;
};

export type CorpusNode = {
  id: string;
  name: string;
  type: 'root' | 'group' | 'skill';
  path: string;
  children?: CorpusNode[];
  skillId?: string;
  description?: string;
  tags?: string[];
  relatedSkills?: string[];
};

export type SkillCorpus = {
  generatedAt: string | null;
  sourceRoot: string;
  stats: {
    skillCount: number;
    nodeCount: number;
    maxDepth: number;
  };
  skills: SkillRecord[];
  tree: CorpusNode;
};

export type VisibleNode = {
  id: string;
  x: number;
  y: number;
  depth: number;
  data: CorpusNode;
  parentId?: string;
  hasChildren: boolean;
};

export type RelatedSkillReference = {
  label: string;
  skillId: string | null;
};

export type DiagramType =
  | 'tree'
  | 'sunburst'
  | 'circle-pack'
  | 'force-tree'
  | 'edge-bundle'
  | 'profile-fit'
  | 'profile-constellation'
  | 'fit-lanes';

export type SkillLink = {
  source: string;
  target: string;
};

export type SkillOverlap = SkillLink & {
  metadataScore: number;
  bodyScore: number;
  score: number;
  reason: 'nested' | 'text' | 'metadata';
};

export type ProfileRole = {
  id: string;
  description: string;
};

export type ProfileRoles = {
  generatedAt: string;
  profiles: ProfileRole[];
};

export type ProfileSkill = {
  disabled?: boolean;
  uses?: number;
  lastUsed?: string;
  othersUsedSince?: number; // without uses of its own: how many other skills were used since it was added
};

export type ProfileSkills = {
  generatedAt: string;
  profiles: {
    id: string;
    history: 'recorded' | 'copied' | 'none'; // 'copied': cloned from another profile, so those uses are left out
    totalUses: number; // its own uses of any skill, in the corpus or not
    lastUsed: string; // YYYY-MM-DD, or empty
    installed: number; // skills in the profile, in the corpus or not
    // Only for the next snapshot, to recognize the profile and what came with a clone:
    folderMs?: number; // when its folder was created, or 0 if the file system does not say
    bornMs?: number; // the same for its first folder, before a backup was restored
    copiedUses?: Record<string, number>; // by the creation date of each usage record, in the corpus or not
    skills: Record<string, ProfileSkill>; // by corpus skill id
  }[];
};

export type ProfileFit = {
  score: number;
  band: 'none' | 'weak' | 'medium' | 'strong';
  words: string[]; // role words the skill also uses, most distinctive first
};
