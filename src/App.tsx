import { useEffect, useMemo, useState } from 'react';
import { hierarchy, tree as d3Tree, type HierarchyNode } from 'd3';
import { loadCorpus } from './lib/loadCorpus';
import { loadProfileRoles, loadProfileSkills } from './lib/loadProfileSnapshots';
import { scoreProfileFit } from './lib/profileFit.mjs';
import { buildRelatedLinks } from './lib/skillRelations.mjs';
import { ALL_PROFILES, createMarkers } from './lib/skillStatus.mjs';
import type { CorpusNode, DiagramType, ProfileRoles, ProfileSkills, RelatedSkillReference, SkillCorpus, SkillOverlap, SkillRecord, VisibleNode } from './types';
import { CirclePackingView } from './components/CirclePackingView';
import { EdgeBundleView } from './components/EdgeBundleView';
import { ForceTreeView } from './components/ForceTreeView';
import { FitLanesView } from './components/FitLanesView';
import { ProfileConstellationView } from './components/ProfileConstellationView';
import { ProfileFitView } from './components/ProfileFitView';
import { MarkerBar } from './components/SkillMarker';
import { TreeTableView } from './components/TreeTableView';
import { SunburstView } from './components/SunburstView';
import { DetailsPanel } from './components/DetailsPanel';
import { MergeCandidates } from './components/MergeCandidates';

function collectExpandedIds(node: CorpusNode, depth = 0, result = new Set<string>()) {
  if (depth === 0) {
    result.add(node.id);
  }

  node.children?.forEach((child) => collectExpandedIds(child, depth + 1, result));
  return result;
}

function flattenVisibleNodes(node: CorpusNode, expandedIds: Set<string>): VisibleNode[] {
  const root = hierarchy(node, (current: CorpusNode) => {
    if (!current.children?.length) return null;
    return expandedIds.has(current.id) ? current.children : null;
  });

  const layout = d3Tree<CorpusNode>().nodeSize([36, 240]);
  const positionedRoot = layout(root);

  return positionedRoot.descendants().map((entry: HierarchyNode<CorpusNode>) => ({
    id: entry.data.id,
    x: entry.x ?? 0,
    y: entry.y ?? 0,
    depth: entry.depth,
    data: entry.data,
    parentId: entry.parent?.data.id,
    hasChildren: Boolean(entry.data.children?.length),
  }));
}

function normalizeSearchTerm(value: string) {
  return value.trim().toLowerCase();
}

function matchesSkillQuery(skill: SkillRecord, normalizedQuery: string) {
  if (!normalizedQuery) return true;

  const haystacks = [skill.name, skill.slug, ...skill.tags].map((value) => value.toLowerCase());
  return haystacks.some((value) => value.includes(normalizedQuery));
}

function filterTree(node: CorpusNode, visibleSkillIds: Set<string>): CorpusNode | null {
  if (node.type === 'skill') {
    return node.skillId && visibleSkillIds.has(node.skillId) ? { ...node } : null;
  }

  const filteredChildren = node.children
    ?.map((child) => filterTree(child, visibleSkillIds))
    .filter((child): child is CorpusNode => Boolean(child)) ?? [];

  if (node.type === 'root' || filteredChildren.length > 0) {
    return {
      ...node,
      children: filteredChildren,
    };
  }

  return null;
}

function buildSkillAncestorMap(node: CorpusNode, ancestorIds: string[] = [], result = new Map<string, string[]>()) {
  if (node.type === 'skill' && node.skillId) {
    result.set(node.skillId, ancestorIds);
    return result;
  }

  const nextAncestors = node.children?.length ? [...ancestorIds, node.id] : ancestorIds;
  node.children?.forEach((child) => buildSkillAncestorMap(child, nextAncestors, result));
  return result;
}

function buildRelatedSkillReferences(selectedSkill: SkillRecord | null): RelatedSkillReference[] {
  if (!selectedSkill) return [];

  return selectedSkill.relatedSkills.map((label, index) => ({
    label,
    skillId: selectedSkill.relatedSkillIds?.[index] ?? null,
  }));
}

function App() {
  const [corpus, setCorpus] = useState<SkillCorpus | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set(['root']));
  const [diagramType, setDiagramType] = useState<DiagramType>('tree');
  const [searchTerm, setSearchTerm] = useState('');
  const [sunburstPath, setSunburstPath] = useState<string[]>(['root']); // ids down to the opened folder
  const [error, setError] = useState<string | null>(null);
  const [overlaps, setOverlaps] = useState<SkillOverlap[] | null>(null); // null until scored
  const [overlapsFailed, setOverlapsFailed] = useState(false);
  const [profileRoles, setProfileRoles] = useState<ProfileRoles | null>(null); // null when there is no snapshot
  const [profileSkills, setProfileSkills] = useState<ProfileSkills | null>(null); // null when there is no snapshot
  const [markerScope, setMarkerScope] = useState<string | null>(ALL_PROFILES); // a profile id, or null for no markers

  useEffect(() => {
    loadCorpus()
      .then((loadedCorpus) => {
        setCorpus(loadedCorpus);
        setExpandedIds(collectExpandedIds(loadedCorpus.tree));
        setSelectedSkillId(loadedCorpus.skills[0]?.id ?? null);
      })
      .catch((loadError) => {
        setError(loadError instanceof Error ? loadError.message : 'Failed to load corpus');
      });
  }, []);

  useEffect(() => {
    loadProfileRoles().then(setProfileRoles);
    loadProfileSkills().then(setProfileSkills);
  }, []);

  const skillsById = useMemo(() => {
    const map = new Map<string, SkillRecord>();
    corpus?.skills.forEach((skill: SkillRecord) => map.set(skill.id, skill));
    return map;
  }, [corpus]);

  // Scored over the whole corpus, so a search never changes a skill's fit.
  const profileFit = useMemo(
    () => (corpus && profileRoles ? scoreProfileFit(corpus.skills, profileRoles.profiles) : null),
    [corpus, profileRoles],
  );

  const markers = useMemo(
    () => (profileSkills && markerScope ? createMarkers(profileSkills, markerScope) : null),
    [markerScope, profileSkills],
  );

  const relatedLinks = useMemo(() => (corpus ? buildRelatedLinks(corpus.skills) : []), [corpus]);

  useEffect(() => {
    if (!corpus) return;

    setOverlaps(null);
    setOverlapsFailed(false);
    const worker = new Worker(new URL('./lib/overlapWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<SkillOverlap[]>) => {
      setOverlaps(event.data);
      worker.terminate();
    };
    worker.onerror = () => setOverlapsFailed(true);
    worker.postMessage(corpus.skills);
    return () => worker.terminate();
  }, [corpus]);

  const normalizedSearchTerm = useMemo(() => normalizeSearchTerm(searchTerm), [searchTerm]);

  const filteredSkills = useMemo(() => {
    if (!corpus) return [];
    return corpus.skills.filter((skill) => matchesSkillQuery(skill, normalizedSearchTerm));
  }, [corpus, normalizedSearchTerm]);

  const filteredSkillIds = useMemo(() => new Set(filteredSkills.map((skill) => skill.id)), [filteredSkills]);

  // Keep a pair when either side matches, so searching for one skill shows what it overlaps with.
  const visibleOverlaps = useMemo(
    () => overlaps?.filter(({ source, target }) => filteredSkillIds.has(source) || filteredSkillIds.has(target)) ?? null,
    [filteredSkillIds, overlaps],
  );

  // Must not depend on the selection: a new tree makes the diagrams redraw and lose their zoom.
  const filteredTree = useMemo(() => {
    if (!corpus) return null;
    return filterTree(corpus.tree, filteredSkillIds);
  }, [corpus, filteredSkillIds]);

  const skillAncestorMap = useMemo(() => {
    if (!corpus) return new Map<string, string[]>();
    return buildSkillAncestorMap(corpus.tree);
  }, [corpus]);

  const selectedSkill = selectedSkillId ? skillsById.get(selectedSkillId) ?? null : null;

  const relatedSkillReferences = useMemo(() => buildRelatedSkillReferences(selectedSkill), [selectedSkill]);

  const relatedSkillIds = useMemo(
    () => new Set(relatedSkillReferences.flatMap((reference) => (reference.skillId ? [reference.skillId] : []))),
    [relatedSkillReferences],
  );

  const effectiveExpandedIds = useMemo(() => {
    const next = new Set(expandedIds);
    next.add('root');
    return next;
  }, [expandedIds]);

  // When a skill is selected (via search auto-select, details panel, or tree click),
  // expand its ancestor groups once so the user can see it in context.
  // This is a side effect, not a derived override — user collapses are preserved.
  useEffect(() => {
    if (!selectedSkillId || !skillAncestorMap.size) return;

    setExpandedIds((current) => {
      const ancestors = skillAncestorMap.get(selectedSkillId);
      if (!ancestors?.length) return current;

      const hasAll = ancestors.every((id) => current.has(id));
      if (hasAll) return current;

      const next = new Set(current);
      ancestors.forEach((id) => next.add(id));
      return next;
    });
  }, [selectedSkillId, skillAncestorMap]);

  useEffect(() => {
    if (!corpus) return;

    if (!normalizedSearchTerm) {
      setExpandedIds(new Set(['root']));
      return;
    }

    const ancestorMap = buildSkillAncestorMap(corpus.tree);
    const next = new Set<string>(['root']);

    corpus.skills
      .filter((skill: SkillRecord) => matchesSkillQuery(skill, normalizedSearchTerm))
      .forEach((skill: SkillRecord) => {
        ancestorMap.get(skill.id)?.forEach((ancestorId) => next.add(ancestorId));
      });

    setExpandedIds(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedSearchTerm, corpus]);

  const visibleNodes = useMemo(() => {
    if (!filteredTree) return [];
    return flattenVisibleNodes(filteredTree, effectiveExpandedIds);
  }, [effectiveExpandedIds, filteredTree]);

  // Runs when the results change, not when the selection does, so a related skill or merge
  // candidate outside the current search can still be opened.
  useEffect(() => {
    if (!corpus) return;

    setSelectedSkillId((current) =>
      current && filteredSkillIds.has(current) ? current : filteredSkills[0]?.id ?? null,
    );
  }, [corpus, filteredSkillIds, filteredSkills]);

  const handleSelectSkill = (skillId: string) => {
    setSelectedSkillId(skillId);
  };

  const toggleNode = (node: CorpusNode) => {
    if (!node.children?.length) {
      if (node.skillId) {
        handleSelectSkill(node.skillId);
      }
      return;
    }

    setExpandedIds((current: Set<string>) => {
      const next = new Set(current);
      if (next.has(node.id)) {
        next.delete(node.id);
      } else {
        next.add(node.id);
      }
      return next;
    });
  };

  if (error) {
    return <div className="app-shell"><p className="status-card error">{error}</p></div>;
  }

  if (!corpus) {
    return <div className="app-shell"><p className="status-card">Loading Hermes skill corpus…</p></div>;
  }

  return (
    <div className="app-shell">
      <header className="page-header">
        <div>
          <p className="eyebrow">Phase 1.1</p>
          <h1>Hermes Skill Corpus Explorer</h1>
          <p className="subtitle">
            Local D3 hierarchy explorer for skills generated from <code>{corpus.sourceRoot}</code>
          </p>
        </div>
        <div className="stats-grid">
          <div>
            <strong>{corpus.stats.skillCount}</strong>
            <span>skills</span>
          </div>
          <div>
            <strong>{corpus.stats.nodeCount}</strong>
            <span>nodes</span>
          </div>
          <div>
            <strong>{corpus.stats.maxDepth}</strong>
            <span>max depth</span>
          </div>
        </div>
      </header>

      <main className="layout-grid">
        <section className="panel tree-panel">
          <div className="panel-header">
            <h2>Hierarchy</h2>
            <p>
              {diagramType === 'tree'
                ? 'Every folder and skill, with what each Hermes profile has installed and used. Click a folder to open it, a skill to inspect details, or a column name to sort.'
                : diagramType === 'sunburst'
                  ? 'Search by skill name or tag, then click a folder to open it, the center to go back up, or a skill to inspect details. Scroll or pinch to zoom in on names, drag to pan.'
                  : diagramType === 'circle-pack'
                    ? 'Search by skill name or tag, then scroll or pinch to zoom, drag to pan, click a group circle to zoom in, click the background to zoom out, or click a skill circle to inspect details.'
                    : diagramType === 'edge-bundle'
                      ? 'Skills sit around the ring by category, and curves join skills that relate to each other. Hover to preview links, click to select, scroll to zoom in on names, drag to pan.'
                      : diagramType === 'profile-fit'
                        ? 'Each cell shows how closely a skill matches a profile’s role description. Open a category to see its skills, or click a profile name to rank skills for it.'
                        : diagramType === 'profile-constellation'
                          ? 'Skills gather around the profiles whose role they fit, and shared skills sit in between. Hover to trace links, click a profile to focus on it, scroll to zoom in on names, drag to pan.'
                          : diagramType === 'fit-lanes'
                            ? 'One lane per profile, with the best fits on the right. Hover a skill to compare it across profiles, or click it to inspect details.'
                            : 'Search by skill name or tag, then scroll or pinch to zoom, drag to pan, drag nodes to rearrange the layout, click folders to expand or collapse, or click skills to inspect details.'}
            </p>
          </div>

          <div className="tree-toolbar">
            <div className="diagram-toggle" role="group" aria-label="Diagram type">
              <button
                className={diagramType === 'tree' ? 'active' : ''}
                onClick={() => setDiagramType('tree')}
                type="button"
              >
                Tree table
              </button>
              <button
                className={diagramType === 'sunburst' ? 'active' : ''}
                onClick={() => setDiagramType('sunburst')}
                type="button"
              >
                Zoomable sunburst
              </button>
              <button
                className={diagramType === 'circle-pack' ? 'active' : ''}
                onClick={() => setDiagramType('circle-pack')}
                type="button"
              >
                Circle packing
              </button>
              <button
                className={diagramType === 'force-tree' ? 'active' : ''}
                onClick={() => setDiagramType('force-tree')}
                type="button"
              >
                Force-directed tree
              </button>
              <button
                className={diagramType === 'edge-bundle' ? 'active' : ''}
                onClick={() => setDiagramType('edge-bundle')}
                type="button"
              >
                Skill links
              </button>
              <button
                className={diagramType === 'profile-fit' ? 'active' : ''}
                onClick={() => setDiagramType('profile-fit')}
                type="button"
              >
                Profile fit
              </button>
              <button
                className={diagramType === 'profile-constellation' ? 'active' : ''}
                onClick={() => setDiagramType('profile-constellation')}
                type="button"
              >
                Constellation
              </button>
              <button
                className={diagramType === 'fit-lanes' ? 'active' : ''}
                onClick={() => setDiagramType('fit-lanes')}
                type="button"
              >
                Fit lanes
              </button>
            </div>
            <label className="search-field" htmlFor="skill-search">
              <span>Search skills</span>
              <input
                id="skill-search"
                type="search"
                placeholder="Try: browser, kubernetes, macos…"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
              />
            </label>
            <div className="filter-summary">
              <strong>{filteredSkills.length}</strong>
              <span>{filteredSkills.length === corpus.stats.skillCount ? 'all skills visible' : 'matching skills visible'}</span>
            </div>
          </div>

          <MarkerBar
            markers={markers}
            onScopeChange={setMarkerScope}
            snapshot={profileSkills}
            visibleSkillIds={filteredSkillIds}
          />

          {filteredTree && visibleNodes.length > 0 ? (
            diagramType === 'tree' ? (
              <TreeTableView
                expandedIds={effectiveExpandedIds}
                highlightedSkillIds={relatedSkillIds}
                markers={markers}
                onExpand={setExpandedIds}
                onNodeClick={toggleNode}
                selectedSkillId={selectedSkillId}
                snapshot={profileSkills}
                tree={filteredTree}
              />
            ) : diagramType === 'sunburst' ? (
              <SunburstView
                highlightedSkillIds={relatedSkillIds}
                markers={markers}
                onOpen={setSunburstPath}
                onSelectSkill={handleSelectSkill}
                openPath={sunburstPath}
                selectedSkillId={selectedSkillId}
                tree={filteredTree}
              />
            ) : diagramType === 'circle-pack' ? (
              <CirclePackingView
                highlightedSkillIds={relatedSkillIds}
                markers={markers}
                onSelectSkill={handleSelectSkill}
                selectedSkillId={selectedSkillId}
                tree={filteredTree}
              />
            ) : diagramType === 'edge-bundle' ? (
              <EdgeBundleView
                markers={markers}
                onSelectSkill={handleSelectSkill}
                overlaps={overlaps}
                relatedLinks={relatedLinks}
                selectedSkillId={selectedSkillId}
                tree={filteredTree}
              />
            ) : diagramType === 'profile-fit' ? (
              <ProfileFitView
                fitBySkillId={profileFit}
                markers={markers}
                onSelectSkill={handleSelectSkill}
                roles={profileRoles}
                searching={Boolean(normalizedSearchTerm)}
                selectedSkillId={selectedSkillId}
                skills={filteredSkills}
              />
            ) : diagramType === 'profile-constellation' ? (
              <ProfileConstellationView
                fitBySkillId={profileFit}
                markers={markers}
                onSelectSkill={handleSelectSkill}
                roles={profileRoles}
                selectedSkillId={selectedSkillId}
                skills={corpus.skills}
                visibleSkillIds={filteredSkillIds}
              />
            ) : diagramType === 'fit-lanes' ? (
              <FitLanesView
                fitBySkillId={profileFit}
                markers={markers}
                onSelectSkill={handleSelectSkill}
                roles={profileRoles}
                selectedSkillId={selectedSkillId}
                skills={corpus.skills}
                visibleSkillIds={filteredSkillIds}
              />
            ) : (
              <ForceTreeView
                expandedIds={effectiveExpandedIds}
                highlightedSkillIds={relatedSkillIds}
                markers={markers}
                nodes={visibleNodes}
                onNodeClick={toggleNode}
                selectedSkillId={selectedSkillId}
              />
            )
          ) : (
            <div className="tree-empty-state">
              <p>No skills matched “{searchTerm}”. Try a different name or tag.</p>
            </div>
          )}

          <MergeCandidates
            onSelectSkill={handleSelectSkill}
            failed={overlapsFailed}
            overlaps={visibleOverlaps}
            selectedSkillId={selectedSkillId}
            skillsById={skillsById}
          />
        </section>

        <DetailsPanel
          generatedAt={corpus.generatedAt}
          onSelectSkill={handleSelectSkill}
          profileSkills={profileSkills}
          relatedSkills={relatedSkillReferences}
          selectedSkill={selectedSkill}
        />
      </main>
    </div>
  );
}

export default App;
