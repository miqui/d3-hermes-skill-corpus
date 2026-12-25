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

export type DiagramType = 'tree' | 'sunburst' | 'circle-pack' | 'force-tree' | 'edge-bundle';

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
