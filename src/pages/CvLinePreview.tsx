import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeCvEvidence, previewWording } from '@/lib/cv-evidence';
import { evidenceStatusLabels } from '@/lib/evidence-labels';
import { EXAMPLE_AD, EXAMPLE_CV } from '@/lib/cv-check-example';

const exampleJob = EXAMPLE_AD.split('\n')[2];
const exampleLine = EXAMPLE_CV.split('\n')[3];
type Match = ReturnType<typeof analyzeCvEvidence>['requirements'][number];

export default function CvLinePreview() {
  const [ready, setReady] = useState(false);
  const [job, setJob] = useState('');
  const [line, setLine] = useState('');
  const [match, setMatch] = useState<Match>();
  const [error, setError] = useState('');
  const jobField = useRef<HTMLTextAreaElement>(null);
  const lineField = useRef<HTMLTextAreaElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const sample = job === exampleJob && line === exampleLine;
  const pairs = match ? previewWording(match) : [];
  function resetResult() { setError(''); setMatch(undefined); }
  const clearPreview = useCallback(() => {
    setJob(''); setLine(''); setMatch(undefined); setError('');
  }, []);
  useEffect(() => {
    setReady(true);
    window.addEventListener('pagehide', clearPreview);
    return () => window.removeEventListener('pagehide', clearPreview);
  }, [clearPreview]);
  useEffect(() => {
    if (match) result.current?.focus();
  }, [match]);

  function compare(requirement: string, cv: string) {
    resetResult();
    const reject = (message: string, first = true) => {
      setError(message);
      (first ? jobField : lineField).current?.focus();
    };
    if (!requirement.trim()) return reject('Paste one requirement from the job posting.');
    if (!cv.trim()) return reject('Paste a line from your CV to compare.', false);
    const items = analyzeCvEvidence(cv, requirement).requirements;
    if (items.length !== 1) return reject('Use one short English requirement, such as “Lead the forecasting process.”');
    setMatch(items[0]);
  }

  return <section className="cvl-preview" aria-labelledby="cvl-preview-title" data-analytics="off">
    <div className="cvl-preview-top">
      <h2 id="cvl-preview-title">Try one requirement</h2>
      {job || line ? <button type="button" className="cvl-text" onClick={() => { clearPreview(); jobField.current?.focus(); }}>Clear</button>
        : <button type="button" disabled={!ready} className="cvl-text" onClick={() => {
          setJob(exampleJob); setLine(exampleLine); compare(exampleJob, exampleLine);
        }}>Try an example</button>}
    </div>
    <p className="cvl-small">Compare English text on this device before signing up. Leave out personal details. The full check starts fresh.</p>
    <label htmlFor="cvl-requirement">Job requirement</label>
    <textarea id="cvl-requirement" disabled={!ready} ref={jobField} maxLength={360} rows={2} value={job} autoComplete="off" spellCheck={false}
      placeholder="Paste one line from the job ad" onChange={e => { resetResult(); setJob(e.target.value); }} />
    <label htmlFor="cvl-line">Your CV line</label>
    <textarea id="cvl-line" disabled={!ready} ref={lineField} maxLength={600} rows={2} value={line} autoComplete="off" spellCheck={false}
      placeholder="Paste a line about work you did" onChange={e => { resetResult(); setLine(e.target.value); }} />
    {error && <p role="alert">{error}</p>}
    {!match ? <button className="jv-btn jv-btn--primary" type="button" disabled={!ready} onClick={() => compare(job, line)}>Compare wording</button>
      : <div className="cvl-result" ref={result} tabIndex={-1} role="group" aria-labelledby="cvl-outcome">
        <strong id="cvl-outcome">{sample && 'Fictional example · '}{evidenceStatusLabels[match.status]}</strong>
        <p>{sample && match.status === 'partial'
          ? 'Preparing forecast inputs shows how you supported the work. It doesn’t show you led it. Keep “supported” unless you owned the process.'
          : match.explanation}</p>
        <p className="cvl-small">Based only on these excerpts. Check the meaning yourself.</p>
        {pairs.length > 0 && <details>
          <summary>Shared terms ({pairs.length})</summary>
          <table aria-label="Wording compared">
            <thead><tr><th scope="col">Job</th><th scope="col">CV line</th></tr></thead>
            <tbody>{pairs.map(pair => <tr key={pair.term}><td>{pair.job}</td><td>{pair.cv}</td></tr>)}</tbody>
          </table>
          <p className="cvl-small">The check groups related words, word forms and abbreviations. A shared term alone doesn’t prove experience.</p>
        </details>}
      </div>}
  </section>;
}
