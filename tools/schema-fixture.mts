// Only used to synthesize prior versions for tests in a disposable database.
export const removeProvider =
  'DROP TABLE provision_claims; DROP TABLE provision_links; DROP TABLE playback_platform;';
export const removeParity =
  removeProvider +
  `
DROP TRIGGER member_auth_changed; DROP TRIGGER member_smtp_changed; DROP TRIGGER member_release_removed;
DROP TABLE member_delivery; DROP TABLE member_devices; DROP TABLE member_preferences; DROP TABLE member_challenges; DROP TABLE member_mailboxes; DROP TABLE member_mail_config;
DROP TABLE library_albums; DROP TABLE library_sync;
DROP TABLE issue_comments; DROP TABLE music_issues; DROP TABLE music_tags; DROP TABLE music_blocks; DROP TABLE watch_releases; DROP TABLE watchlist;
DROP INDEX requests_by_follower; DROP INDEX request_by_decision;
DROP TABLE request_preflight_failures; DROP TABLE request_transfers; DROP TABLE request_options; DROP TABLE request_presets; DROP TABLE request_auto_type; DROP TABLE request_windows;
DROP TABLE job_controls; DROP TABLE transfers; DROP TABLE profiles; DROP TABLE layouts;
DROP TRIGGER revoke_rules; DROP TRIGGER remove_rules; DROP TABLE permission_rules; DROP TABLE access_revision;`;
