import { useState } from 'react';
import type { Session } from '../shared/contracts.mts';
import type {
  DeliveryPreset,
  PresetRule,
  PresetChoices,
  Entry,
} from '../shared/request-parity.mts';
import { ruleOrder, suggestedPreset } from '../shared/request-parity.mts';
import { Button } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';
import { Schedule, type Act } from './request-controls.tsx';

const presetsPath = 'requests/presets';
function description(p: DeliveryPreset) {
  return (
    'Root #' +
    p.root +
    ' · Quality #' +
    p.quality +
    ' · Metadata #' +
    p.metadata +
    (p.tag ? ' · Tag #' + p.tag : ' · No tag')
  );
}
export function PresetPolicy({ session }: { session: Session }) {
  const { data, busy, error, feedback, change } = usePanel<PresetRule[]>(
    session,
    presetsPath,
  );
  const [open, show] = useState(false);
  return (
    <article>
      <h2>Delivery presets</h2>
      <p>
        Approve a combination of Lidarr settings for a new artist. An advanced
        reviewer can choose one preset instead of installation defaults.
        Existing artists keep their own settings.
      </p>
      {feedback}
      {data && !error && (
        <fieldset disabled={busy} aria-label="Delivery presets">
          {data.length > 0 && (
            <PresetRules
              key={ruleOrder(data)}
              presets={data}
              save={(next) =>
                void change(
                  () =>
                    request<PresetRule[]>(presetsPath + '/rules', session, {
                      previous: ruleOrder(data),
                      next,
                    }),
                  'Recommendation order saved.',
                )
              }
              retire={(p) => {
                if (
                  confirm(
                    'Retire “' +
                      p.name +
                      '”? Future approvals will no longer offer this preset.',
                  )
                )
                  void change(
                    () =>
                      request<PresetRule[]>(presetsPath + '/retire', session, {
                        id: String(p.id),
                      }),
                    'Preset retired.',
                  );
              }}
            />
          )}
          {open ? (
            <NewPreset
              session={session}
              close={() => show(false)}
              save={(fields) =>
                void change(async () => {
                  const result = await request<PresetRule[]>(
                    presetsPath,
                    session,
                    fields,
                  );
                  show(false);
                  return result;
                }, 'Delivery preset saved.')
              }
            />
          ) : (
            <Button disabled={data.length >= 20} onClick={() => show(true)}>
              Read Lidarr settings to add a preset
            </Button>
          )}
        </fieldset>
      )}
    </article>
  );
}

function PresetRules({
  presets,
  save,
  retire,
}: {
  presets: PresetRule[];
  save: (next: string) => void;
  retire: (p: PresetRule) => void;
}) {
  const [rules, set] = useState(presets);
  const dirty = ruleOrder(presets) !== ruleOrder(rules);
  function move(index: number, offset: number) {
    const updated = [...rules];
    updated.splice(index, 1);
    updated.splice(index + offset, 0, rules[index]);
    set(updated);
  }
  return (
    <section
      className="request-rule-list"
      aria-label="Delivery recommendations"
    >
      <h3>Recommendation order</h3>
      <p>
        The first matching rule suggests a preset for individual review. The
        reviewer must select it before approving. Automatic and batch approvals
        use installation defaults.
      </p>
      {rules.map((p, index) => (
        <div key={p.id} className="request-actions request-preset">
          <p>
            <strong>
              {index + 1}. {p.name}
            </strong>
            <br />
            {description(p)}
          </p>
          <label>
            Suggest for
            <select
              value={p.applies}
              aria-label={'Suggest ' + p.name + ' for'}
              onChange={(e) =>
                set(
                  rules.map((rule) =>
                    rule.id === p.id
                      ? {
                          ...p,
                          applies: e.target.value as PresetRule['applies'],
                        }
                      : rule,
                  ),
                )
              }
            >
              <option value="off">Manual only</option>
              <option value="Album">Albums</option>
              <option value="EP">EPs</option>
              <option value="both">Albums and EPs</option>
            </select>
          </label>
          <Button
            disabled={index === 0}
            aria-label={'Move ' + p.name + ' up'}
            onClick={() => move(index, -1)}
          >
            Up
          </Button>
          <Button
            disabled={index === rules.length - 1}
            aria-label={'Move ' + p.name + ' down'}
            onClick={() => move(index, 1)}
          >
            Down
          </Button>
          <Button
            disabled={dirty}
            aria-label={'Retire ' + p.name}
            onClick={() => retire(p)}
          >
            Retire
          </Button>
        </div>
      ))}
      <p role="status">
        Album suggestion · {suggestedPreset(rules, 'Album')?.name ?? 'None'}
        <br />
        EP suggestion · {suggestedPreset(rules, 'EP')?.name ?? 'None'}
      </p>
      <div className="request-actions">
        <Button
          className="primary"
          disabled={!dirty}
          onClick={() => save(ruleOrder(rules))}
        >
          Save recommendations
        </Button>
        <Button disabled={!dirty} onClick={() => set(presets)}>
          Discard changes
        </Button>
      </div>
    </section>
  );
}

function NewPreset({
  session,
  save,
  close,
}: {
  session: Session;
  save: (fields: Record<string, string>) => void;
  close: () => void;
}) {
  const { data, feedback, error } = usePanel<PresetChoices>(
    session,
    presetsPath + '/choices',
  );
  return (
    <>
      {feedback}
      {data && !error && (
        <form
          className="request-presets"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(
              new FormData(e.currentTarget),
            ) as Record<string, string>;
            if (confirm('Approve this preset for future new artists?'))
              save({ ...fields, revision: data.revision });
          }}
        >
          <label>
            Preset name
            <input
              name="name"
              maxLength={60}
              required
              placeholder="Studio albums"
            />
          </label>
          {(['folders', 'quality', 'metadata'] as const).map((field) => (
            <label key={field}>
              {
                {
                  folders: 'Root folder',
                  quality: 'Quality profile',
                  metadata: 'Metadata profile',
                }[field]
              }
              <select required name={field === 'folders' ? 'root' : field}>
                <option value="">Choose an option</option>
                {data[field].map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name} · #{choice.id}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label>
            Artist tag
            <select name="tag">
              <option value="">No tag</option>
              {data.tags.map((id) => (
                <option key={id} value={id}>
                  Tag #{id}
                </option>
              ))}
            </select>
          </label>
          <p>
            Check tag IDs in Lidarr before saving. A tag can change which
            indexers handle searches.
          </p>
          <Button type="submit" className="primary">
            Save preset
          </Button>
        </form>
      )}
      <Button onClick={close}>Cancel</Button>
    </>
  );
}

function PresetSelect({
  session,
  kind,
  initial,
}: {
  session: Session;
  kind: string;
  initial?: number | null;
}) {
  const { data, feedback, error } = usePanel<PresetRule[]>(
    session,
    presetsPath,
  );
  const [choice, select] = useState(String(initial ?? ''));
  const current = data?.find((p) => String(p.id) === choice);
  if (!data || error)
    return (
      <>
        {feedback}
        <p>
          {initial
            ? 'Wait for the current preset before editing.'
            : 'Installation defaults apply unless you select a preset.'}
        </p>
      </>
    );
  if (!data.length) return <p>New artists use the installation defaults.</p>;
  const suggested = suggestedPreset(data, kind);
  return (
    <>
      {suggested && (
        <p>
          Rule {data.indexOf(suggested) + 1} suggests{' '}
          <strong>{suggested.name}</strong> · {description(suggested)}{' '}
          <Button
            disabled={choice === String(suggested.id)}
            onClick={() => select(String(suggested.id))}
          >
            Use suggestion
          </Button>
        </p>
      )}
      <label>
        New artist settings
        <select
          name="preset"
          value={choice}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Installation defaults</option>
          {data.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <p>
        {current
          ? description(current) +
            ' · Delivery stops if this artist already exists.'
          : 'Existing artists keep their own settings.'}
      </p>
    </>
  );
}
export function DeliveryOptions({
  session,
  entry,
}: {
  session: Session;
  entry: Entry;
}) {
  return (
    <>
      {entry.local ? (
        <p>Existing artist settings stay unchanged.</p>
      ) : (
        <PresetSelect
          session={session}
          kind={entry.type}
          initial={entry.edit?.presetId}
        />
      )}
      {entry.release && (
        <label className="request-select">
          <input
            type="checkbox"
            value="1"
            name="strict"
            defaultChecked={entry.requireEdition}
          />
          <span>
            Require the monitored edition and track count to stay unchanged
            before delivery.
          </span>
        </label>
      )}
    </>
  );
}

export function EditDelivery({
  session,
  entry,
  act,
}: {
  session: Session;
  entry: Entry;
  act: Act;
}) {
  const [editing, open] = useState(false);
  const options = entry.edit;
  if (!options) return null;
  if (!editing)
    return <Button onClick={() => open(true)}>Edit delivery options</Button>;
  return (
    <form
      className="request-decision"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        if (options.presetId && !fields.has('preset')) return;
        if (!confirm('Approve these settings and restart the delivery timer?'))
          return;
        act(
          'options',
          {
            id: String(entry.id),
            version: String(options.version),
            preset: String(fields.get('preset') ?? ''),
            strict: fields.has('strict') ? '1' : '0',
            delay: String(fields.get('delay')),
          },
          'Delivery options changed.',
        );
      }}
    >
      <p>
        Changing delivery requires signing in within the last five minutes. This
        rechecks the original request and records you as its approver. The
        requester and release group stay the same.
      </p>
      <Schedule after={options.delay} />
      <DeliveryOptions session={session} entry={entry} />
      <div className="request-actions">
        <Button onClick={() => open(false)}>Cancel</Button>
        <Button className="primary" type="submit">
          Confirm delivery changes
        </Button>
      </div>
    </form>
  );
}
