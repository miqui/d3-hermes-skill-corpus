import type { SkillOverlap, SkillRecord } from '../types';

type MergeCandidatesProps = {
  overlaps: SkillOverlap[] | null; // null until scored
  failed: boolean;
  skillsById: Map<string, SkillRecord>;
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

const REASON_LABELS: Record<SkillOverlap['reason'], string> = {
  nested: 'One is inside the other’s folder',
  text: 'Shared text',
  metadata: 'Similar name, tags or description',
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

export function MergeCandidates({ failed, onSelectSkill, overlaps, selectedSkillId, skillsById }: MergeCandidatesProps) {
  const renderSkill = (skillId: string) => {
    const skill = skillsById.get(skillId);
    return (
      <>
        <button
          aria-pressed={skillId === selectedSkillId}
          className="merge-skill"
          onClick={() => onSelectSkill(skillId)}
          type="button"
        >
          {skill?.name ?? skillId}
        </button>
        <span className="merge-skill-path">{skill?.categoryPath.join(' / ') || 'top level'}</span>
      </>
    );
  };

  let message = 'Comparing skills…';
  if (failed) message = 'Could not compare skills. Reload the page to try again.';
  else if (overlaps?.length === 0) message = 'No overlapping skills among the current results.';
  else if (overlaps) {
    message = `${overlaps.length} ${overlaps.length === 1 ? 'pair' : 'pairs'} of skills that look alike, strongest first. Click a skill to read it.`;
  }

  return (
    <section className="merge-candidates" aria-labelledby="merge-candidates-title">
      <h2 id="merge-candidates-title">Merge candidates</h2>
      <p role="status">{message}</p>
      {overlaps && overlaps.length > 0 && (
        <div className="merge-table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Skill</th>
                <th scope="col">Overlaps with</th>
                <th scope="col">Why</th>
                <th className="numeric" scope="col">Metadata match</th>
                <th className="numeric" scope="col">Text match</th>
              </tr>
            </thead>
            <tbody>
              {overlaps.map((overlap) => (
                <tr key={`${overlap.source}:${overlap.target}`}>
                  <td>{renderSkill(overlap.source)}</td>
                  <td>{renderSkill(overlap.target)}</td>
                  <td>{REASON_LABELS[overlap.reason]}</td>
                  <td className="numeric">{percent(overlap.metadataScore)}</td>
                  <td className="numeric">{percent(overlap.bodyScore)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
