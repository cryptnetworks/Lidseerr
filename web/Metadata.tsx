import { useState } from 'react';
import { CheckIcon, SignalIcon } from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import { request } from './api.mts';
import { Button, Timestamp } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';

type Settings = {
  revision: number;
  artist: string;
  album: string;
  search: boolean;
  tested: number | null;
  available: boolean;
};

const options = {
  artist: ['Artist Metadata Provider', 'Add artist type, location and genres.'],
  album: [
    'Album Metadata Provider',
    'Add the first release date and release group details.',
  ],
};

function Providers({
  session,
  data,
  panel,
}: {
  session: Session;
  data: Settings;
  panel: ReturnType<typeof usePanel<Settings>>;
}) {
  const [choices, set] = useState({ artist: data.artist, album: data.album });
  const [search, setSearch] = useState(data.search);
  const { busy, change } = panel;
  const revision = String(data.revision);
  const changed =
    search !== data.search ||
    choices.artist !== data.artist ||
    choices.album !== data.album;
  const active =
    data.search ||
    data.artist === 'MusicBrainz' ||
    data.album === 'MusicBrainz';
  function save() {
    if (!changed || busy) return;
    if (
      ((search && !data.search) ||
        (choices.artist === 'MusicBrainz' && data.artist === 'Lidarr') ||
        (choices.album === 'MusicBrainz' && data.album === 'Lidarr')) &&
      !confirm(
        [
          search &&
            !data.search &&
            'Allow members to send search terms and selected artist IDs to musicbrainz.org?',
          ((choices.artist === 'MusicBrainz' && data.artist === 'Lidarr') ||
            (choices.album === 'MusicBrainz' && data.album === 'Lidarr')) &&
            'Allow Lidseerr to send selected public IDs to MusicBrainz when members open album details?',
        ]
          .filter(Boolean)
          .join(' '),
      )
    )
      return;
    void change(
      () =>
        request<Settings>('metadata/save', session, {
          revision,
          ...choices,
          search: search ? '1' : '0',
        }),
      'Metadata providers saved.',
    );
  }
  return (
    <form
      className="setting-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <fieldset disabled={busy}>
        {(['artist', 'album'] as const).map((key) => (
          <div className="setting-row" key={key}>
            <div>
              <strong>{options[key][0]}</strong>
              <p>{options[key][1]}</p>
            </div>
            <select
              aria-label={options[key][0]}
              value={choices[key]}
              onChange={(e) => set({ ...choices, [key]: e.target.value })}
            >
              <option value="Lidarr">Lidarr only</option>
              <option value="MusicBrainz">Lidarr + MusicBrainz</option>
            </select>
          </div>
        ))}
        <div className="setting-row">
          <div>
            <strong>MusicBrainz search</strong>
            <p>
              Let members search artists and albums beyond their library. Only
              searches they choose to run on MusicBrainz send text or artist IDs
              to musicbrainz.org.
            </p>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="Enable MusicBrainz search"
            checked={search}
            onChange={(e) => setSearch(e.target.checked)}
          />
        </div>
        {active && (
          <div className="setting-row">
            <div>
              <strong>MusicBrainz connection</strong>
              <p>Test the saved connection using a public sample artist.</p>
              <p role="status">
                {data.tested === null ? (
                  'Not tested yet'
                ) : (
                  <>
                    {data.available ? 'Connected' : 'Unavailable'} ·{' '}
                    <Timestamp value={data.tested} />
                  </>
                )}
              </p>
            </div>
            <div>
              <Button
                disabled={changed}
                onClick={() =>
                  void change(() =>
                    request<Settings>('metadata/test', session, { revision }),
                  )
                }
              >
                <SignalIcon />
                Test MusicBrainz
              </Button>
            </div>
          </div>
        )}
        <div className="setting-actions">
          <p>
            Save before testing. Both actions require signing in within the last
            five minutes.
          </p>
          <Button className="primary" type="submit" disabled={!changed}>
            <CheckIcon />
            Save Providers
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function Metadata({ session }: { session: Session }) {
  const panel = usePanel<Settings>(session, 'metadata');
  return (
    <>
      <h2>Metadata Providers</h2>
      <p>
        Lidarr determines which album is requested and whether it is available.
        Adding MusicBrainz sends public artist or release group IDs to
        musicbrainz.org when members open Lidarr albums. Details are cached for
        one hour.
      </p>
      {panel.feedback}
      {panel.data && !panel.error && (
        <Providers
          key={panel.data.revision}
          session={session}
          data={panel.data}
          panel={panel}
        />
      )}
    </>
  );
}
