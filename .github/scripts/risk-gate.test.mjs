// Unit tests for the risk-gate decision (RISK.md). Run: node --test .github/scripts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CONTEXT, decide, exitCode, statusFor } from './risk-gate.mjs';

const APPROVERS = [ 'Mike-pw' ];
const BOT = 'performant-agent[bot]';

function labeled( name, actor, at = '2026-12-07T10:00:00Z' ) {
	return { event: 'labeled', label: { name }, actor: { login: actor }, created_at: at };
}
function unlabeled( name, actor, at = '2026-12-07T11:00:00Z' ) {
	return { event: 'unlabeled', label: { name }, actor: { login: actor }, created_at: at };
}
function gate( { labels = [], files = [ 'src/a.php' ], events = [], author = BOT } = {} ) {
	return decide( { labels, files, events, author, approvers: APPROVERS } );
}

test( 'low passes with no approval', () => {
	const r = gate( { labels: [ 'risk:low' ], files: [ 'README.md' ] } );
	assert.equal( r.tier, 'low' );
	assert.equal( r.ok, true );
} );

test( 'medium needs lead-approved', () => {
	const r = gate( { labels: [ 'risk:medium' ] } );
	assert.equal( r.tier, 'medium' );
	assert.equal( r.ok, false );
	assert.match( r.message, /lead-approved/ );
} );

test( 'medium passes with lead-approved added by an approver', () => {
	const r = gate( { labels: [ 'risk:medium', 'lead-approved' ], events: [ labeled( 'lead-approved', 'Mike-pw' ) ] } );
	assert.equal( r.ok, true );
} );

test( 'lead-approved added by the agent bot does not count', () => {
	const r = gate( { labels: [ 'risk:medium', 'lead-approved' ], events: [ labeled( 'lead-approved', BOT ) ] } );
	assert.equal( r.ok, false );
	assert.match( r.message, /lead-approved was added by 'performant-agent\[bot\]'/ );
} );

test( 'the last time a label was added decides who added it', () => {
	const events = [ labeled( 'lead-approved', 'Mike-pw', '2026-12-07T09:00:00Z' ), unlabeled( 'lead-approved', BOT, '2026-12-07T09:30:00Z' ), labeled( 'lead-approved', BOT ) ];
	assert.equal( gate( { labels: [ 'lead-approved' ], events } ).ok, false );
} );

test( 'no risk label at all is medium', () => {
	assert.equal( gate().tier, 'medium' );
} );

test( 'high needs mike-approved, added by Mike', () => {
	assert.equal( gate( { labels: [ 'risk:high' ] } ).ok, false );
	assert.equal( gate( { labels: [ 'risk:high', 'mike-approved' ], events: [ labeled( 'mike-approved', 'Mike-pw' ) ] } ).ok, true );
} );

test( 'mike-approved added by the agent bot fails', () => {
	const r = gate( { labels: [ 'risk:high', 'mike-approved' ], events: [ labeled( 'mike-approved', BOT ) ] } );
	assert.equal( r.ok, false );
	assert.match( r.message, /mike-approved was added by 'performant-agent\[bot\]', not Mike-pw/ );
} );

test( 'needs-human forces high', () => {
	const r = gate( { labels: [ 'risk:low', 'needs-human' ], files: [ 'README.md' ] } );
	assert.equal( r.tier, 'high' );
} );

test( 'needs-human removed by someone other than an approver still counts', () => {
	const events = [ labeled( 'needs-human', 'Mike-pw', '2026-12-07T09:00:00Z' ), unlabeled( 'needs-human', BOT ) ];
	assert.equal( gate( { labels: [ 'risk:medium' ], events } ).tier, 'high' );
} );

test( 'needs-human removed by an approver is gone', () => {
	const events = [ labeled( 'needs-human', BOT, '2026-12-07T09:00:00Z' ), unlabeled( 'needs-human', 'Mike-pw' ) ];
	assert.equal( gate( { labels: [ 'risk:medium' ], events } ).tier, 'medium' );
} );

// The labeler reads its rules from the PR's own .github/labeler.yml, so a PR
// could relabel itself. Anything under .github/ is high whatever the labels say.
test( 'a change under .github/ is high even if the labels say low', () => {
	const r = gate( { labels: [ 'risk:low' ], files: [ '.github/labeler.yml', 'README.md' ] } );
	assert.equal( r.tier, 'high' );
	assert.equal( r.ok, false );
} );

test( 'Dependabot dependency-only updates are medium', () => {
	const r = decide( { labels: [ 'risk:high' ], files: [ 'package.json', 'package-lock.json' ], events: [], author: 'dependabot[bot]', approvers: APPROVERS } );
	assert.equal( r.tier, 'medium' );
} );

test( 'Dependabot action bumps are medium', () => {
	const r = decide( { labels: [ 'risk:high' ], files: [ '.github/workflows/checks.yml' ], events: [], author: 'dependabot[bot]', approvers: APPROVERS } );
	assert.equal( r.tier, 'medium' );
} );

test( 'Dependabot touching anything else stays high', () => {
	const r = decide( { labels: [ 'risk:high' ], files: [ 'package.json', '.github/scripts/risk-gate.mjs' ], events: [], author: 'dependabot[bot]', approvers: APPROVERS } );
	assert.equal( r.tier, 'high' );
} );

// WPORG.md "Keeping up with WordPress releases" (#124): a PR whose only change
// is the "Tested up to" line of readme.txt is low risk and merges itself once
// the full matrix is green. Anything more stays as the labels say.
const BUMP = '@@ -3,7 +3,7 @@ Tags: cron\n Requires at least: 6.8\n-Tested up to: 7.1\n+Tested up to: 7.2\n Requires PHP: 8.0';

test( 'a WordPress release bump (only the "Tested up to" line) is low', () => {
	const r = decide( { labels: [ 'risk:high' ], files: [ 'readme.txt' ], patches: { 'readme.txt': BUMP }, events: [], author: BOT, approvers: APPROVERS } );
	assert.equal( r.tier, 'low' );
	assert.equal( r.ok, true );
} );

test( 'a readme change beyond the "Tested up to" line stays high', () => {
	const more = BUMP.replace( ' Requires PHP: 8.0', '-Requires PHP: 8.0\n+Requires PHP: 7.4' );
	assert.equal( decide( { labels: [ 'risk:high' ], files: [ 'readme.txt' ], patches: { 'readme.txt': more }, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high' );
	const words = BUMP.replace( '+Tested up to: 7.2', '+Tested up to: 7.2\n+Now with AI!' );
	assert.equal( decide( { labels: [ 'risk:high' ], files: [ 'readme.txt' ], patches: { 'readme.txt': words }, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high' );
	const down = BUMP.replace( '-Tested up to: 7.1\n+Tested up to: 7.2', '-Tested up to: 7.2\n+Tested up to: 7.1' );
	assert.equal( decide( { labels: [ 'risk:high' ], files: [ 'readme.txt' ], patches: { 'readme.txt': down }, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high', 'only upwards' );
} );

test( 'a release bump with any other file, a missing patch, or needs-human stays high', () => {
	assert.equal( decide( { labels: [ 'risk:high' ], files: [ 'readme.txt', 'src/a.php' ], patches: { 'readme.txt': BUMP, 'src/a.php': '@@ -1 +1 @@\n-a\n+b' }, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high' );
	assert.equal( decide( { labels: [ 'risk:high' ], files: [ 'readme.txt' ], patches: {}, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high' );
	assert.equal( decide( { labels: [ 'risk:high', 'needs-human' ], files: [ 'readme.txt' ], patches: { 'readme.txt': BUMP }, events: [], author: BOT, approvers: APPROVERS } ).tier, 'high' );
} );

test( 'waiting is pending with who it waits for; a wrong approver is a failure (factory#305)', () => {
	const files = [ 'src/app/page.tsx' ];
	const wait = decide( { labels: [ 'risk:medium' ], files, patches: {}, events: [], author: 'Mike-pw', approvers: APPROVERS } );
	assert.equal( wait.state, 'pending' );
	assert.equal( wait.title, 'Waiting for the lead' );
	const bad = decide( { labels: [ 'risk:medium', 'lead-approved' ], files, patches: {}, events: [ labeled( 'lead-approved', BOT ) ], author: 'Mike-pw', approvers: APPROVERS } );
	assert.equal( bad.state, 'failure' );
	const ok = decide( { labels: [ 'risk:medium', 'lead-approved' ], files, patches: {}, events: [ labeled( 'lead-approved', 'Mike-pw' ) ], author: 'Mike-pw', approvers: APPROVERS } );
	assert.equal( ok.state, 'success' );
} );

test( 'statusFor: success, pending or failure on the risk-gate context, never neutral or skipped', () => {
	assert.equal( CONTEXT, 'risk-gate' );
	assert.deepEqual( statusFor( { state: 'pending', title: 'Waiting for Mike' }, 'https://x/run' ), { state: 'pending', context: 'risk-gate', description: 'Waiting for Mike', target_url: 'https://x/run' } );
	for ( const odd of [ 'neutral', 'skipped', undefined ] ) {
		assert.equal( statusFor( { state: odd, message: 'x' } ).state, 'failure', String( odd ) );
	}
	assert.equal( statusFor( { state: 'pending', title: 'y'.repeat( 300 ) } ).description.length, 140 );
} );

test( 'exitCode: the job fails only for a real problem', () => {
	assert.equal( exitCode( 'success' ), 0 );
	assert.equal( exitCode( 'pending' ), 0 );
	assert.equal( exitCode( 'failure' ), 1 );
	assert.equal( exitCode( undefined ), 1 );
} );

test( 'mike-approved also passes medium: Mike outranks the lead (website#106)', () => {
	const files = [ 'src/app/page.tsx' ];
	const r = decide( { labels: [ 'risk:medium', 'mike-approved' ], files, patches: {}, events: [ labeled( 'mike-approved', 'Mike-pw' ) ], author: 'Mike-pw', approvers: APPROVERS } );
	assert.equal( r.ok, true );
	assert.equal( r.message, 'Approved by Mike.' );
	const bot = decide( { labels: [ 'risk:medium', 'mike-approved' ], files, patches: {}, events: [ labeled( 'mike-approved', BOT ) ], author: BOT, approvers: APPROVERS } );
	assert.equal( bot.ok, false );
	assert.equal( bot.state, 'failure' );
	const both = decide( { labels: [ 'risk:medium', 'lead-approved', 'mike-approved' ], files, patches: {}, events: [ labeled( 'lead-approved', BOT ), labeled( 'mike-approved', 'Mike-pw' ) ], author: BOT, approvers: APPROVERS } );
	assert.equal( both.ok, true, 'one real approval is enough' );
} );
