import { describe, expect, it } from 'vitest';
import { appJwt, dataRepo, installationToken, splitRepo } from '../src/pull/github';
import { fakeFetch, json, testKeys } from './helpers';

const STATE = { head: 'head1', tree: 'tree1', entries: [] };

describe( 'the App sign-in', () => {
	it( 'signs a short-lived JWT with the App\'s PKCS#1 key', async () => {
		const { pkcs1 } = await testKeys();
		const now = Date.parse( '2026-12-12T11:07:00Z' );
		const jwt = await appJwt( { appId: '12345', privateKey: pkcs1, now } );
		const payload = JSON.parse( atob( jwt.split( '.' )[ 1 ]!.replace( /-/g, '+' ).replace( /_/g, '/' ) ) ) as { iss: string; iat: number; exp: number };
		expect( payload.iss ).toBe( '12345' );
		expect( payload.exp - payload.iat ).toBeLessThanOrEqual( 600 );
		expect( payload.iat ).toBe( now / 1000 - 60 );
	} );

	it( 'asks for a token for the one repo with two permissions', async () => {
		const net = fakeFetch( [
			[ 'GET /repos/acme/data/installation', json( { id: 99 } ) ],
			[ 'POST /app/installations/99/access_tokens', json( { token: 'ghs_test' }, 201 ) ],
		] );
		expect( await installationToken( { jwt: 'jwt', owner: 'acme', repo: 'data', fetcher: net.fetch } ) ).toBe( 'ghs_test' );
		expect( net.calls[ 1 ]!.body ).toEqual( { repositories: [ 'data' ], permissions: { contents: 'write', pull_requests: 'write' } } );
	} );

	it( 'says when the App is not installed on the repo', async () => {
		const net = fakeFetch( [ [ '/installation', json( { message: 'Not Found' }, 404 ) ] ] );
		await expect( installationToken( { jwt: 'jwt', owner: 'acme', repo: 'data', fetcher: net.fetch } ) ).rejects.toThrow( "the GitHub App's installation on acme/data: GitHub answered 404: Not Found" );
	} );

	it( 'reads owner/repo and refuses anything else', () => {
		expect( splitRepo( ' Performant-Web/plugin-scout ' ) ).toEqual( { owner: 'Performant-Web', repo: 'plugin-scout' } );
		expect( () => splitRepo( 'https://github.com/acme/data' ) ).toThrow( /owner\/repo/ );
	} );
} );

describe( 'the data repo', () => {
	const repo = ( net: ReturnType<typeof fakeFetch> ) => dataRepo( { token: 'ghs_test', owner: 'acme', repo: 'data', fetcher: net.fetch, sleep: async () => {} } );

	it( 'reads the branch head, its tree and the folder in one request', async () => {
		const net = fakeFetch( [ [ '/graphql', json( { data: { repository: { ref: { target: { oid: 'head1', tree: { oid: 'tree1' } } }, object: { entries: [ { name: '2026-12-08' }, { name: '2026-12-09' } ] } } } } ) ] ] );
		expect( await repo( net ).state( 'search-console/example.com/daily' ) ).toEqual( { head: 'head1', tree: 'tree1', entries: [ '2026-12-08', '2026-12-09' ] } );
		expect( net.calls ).toHaveLength( 1 );
		expect( ( net.calls[ 0 ]!.body as { variables: unknown } ).variables ).toEqual( { owner: 'acme', repo: 'data', ref: 'refs/heads/main', expr: 'main:search-console/example.com/daily' } );
	} );

	it( 'treats a folder that does not exist yet as empty', async () => {
		const net = fakeFetch( [ [ '/graphql', json( { data: { repository: { ref: { target: { oid: 'head1', tree: { oid: 'tree1' } } }, object: null } } } ) ] ] );
		expect( ( await repo( net ).state( 'search-console/example.com/daily' ) ).entries ).toEqual( [] );
	} );

	it( 'fails clearly when the branch is missing', async () => {
		const net = fakeFetch( [ [ '/graphql', json( { data: { repository: { ref: null, object: null } } } ) ] ] );
		await expect( repo( net ).state( 'x' ) ).rejects.toThrow( 'acme/data has no branch "main" this App can read' );
	} );

	it( 'commits the files on top of the branch', async () => {
		const net = fakeFetch( [
			[ 'POST /git/trees', json( { sha: 'tree2' }, 201 ) ],
			[ 'POST /git/commits', json( { sha: 'commit2' }, 201 ) ],
		] );
		expect( await repo( net ).commit( STATE, { 'a/b.csv': 'x\n' }, 'message' ) ).toBe( 'commit2' );
		expect( net.calls[ 0 ]!.body ).toEqual( { base_tree: 'tree1', tree: [ { path: 'a/b.csv', mode: '100644', type: 'blob', content: 'x\n' } ] } );
		expect( net.calls[ 1 ]!.body ).toEqual( { message: 'message', tree: 'tree2', parents: [ 'head1' ] } );
	} );

	it( 'makes no commit when the files change nothing', async () => {
		const net = fakeFetch( [ [ 'POST /git/trees', json( { sha: 'tree1' }, 201 ) ] ] );
		expect( await repo( net ).commit( STATE, { 'a/b.csv': 'x\n' }, 'message' ) ).toBeNull();
		expect( net.calls ).toHaveLength( 1 );
	} );

	const publish = { branch: 'search-console/example.com/daily-202612121107', sha: 'commit2', title: 'Search Console example.com: 2026-12-10', body: 'body' };

	it( 'opens a pull request, merges it and deletes the branch', async () => {
		const net = fakeFetch( [
			[ 'POST /git/refs', json( {}, 201 ) ],
			[ 'POST /pulls', json( { number: 7, html_url: 'https://github.com/acme/data/pull/7', node_id: 'PR_x' }, 201 ) ],
			[ 'PUT /pulls/7/merge', json( { merged: true } ) ],
			[ 'DELETE /git/refs/heads/', new Response( null, { status: 204 } ) ],
		] );
		expect( await repo( net ).publish( publish ) ).toEqual( { number: 7, url: 'https://github.com/acme/data/pull/7', merged: 'merged' } );
		expect( net.calls.map( ( c ) => c.method ) ).toEqual( [ 'POST', 'POST', 'PUT', 'DELETE' ] );
		expect( net.calls[ 0 ]!.body ).toEqual( { ref: 'refs/heads/search-console/example.com/daily-202612121107', sha: 'commit2' } );
		expect( net.calls[ 2 ]!.body ).toEqual( { merge_method: 'squash', commit_title: 'Search Console example.com: 2026-12-10 (#7)' } );
	} );

	it( 'tries the merge again when GitHub is not ready', async () => {
		let tries = 0;
		const net = fakeFetch( [
			[ 'POST /git/refs', json( {}, 201 ) ],
			[ 'POST /pulls', json( { number: 7, html_url: 'u', node_id: 'PR_x' }, 201 ) ],
			[ 'PUT /pulls/7/merge', () => ++tries === 1 ? json( { message: 'Base branch was modified. Review and try the merge again.' }, 405 ) : json( { merged: true } ) ],
			[ 'DELETE /git/refs/heads/', new Response( null, { status: 204 } ) ],
		] );
		expect( ( await repo( net ).publish( publish ) ).merged ).toBe( 'merged' );
		expect( tries ).toBe( 2 );
	} );

	it( 'turns on auto-merge when the repo has checks to wait for', async () => {
		const net = fakeFetch( [
			[ 'POST /git/refs', json( {}, 201 ) ],
			[ 'POST /pulls', json( { number: 7, html_url: 'u', node_id: 'PR_x' }, 201 ) ],
			[ 'PUT /pulls/7/merge', json( { message: 'Required status check "ci" is expected.' }, 405 ) ],
			[ '/graphql', json( { data: { enablePullRequestAutoMerge: { clientMutationId: null } } } ) ],
		] );
		const out = await repo( net ).publish( publish );
		expect( out.merged ).toBe( 'auto-merge' );
		expect( out.note ).toMatch( /Required status check/ );
		expect( net.to( '/git/refs/heads/' ) ).toHaveLength( 0 );
	} );

	it( 'leaves the pull request open, and says why, when nothing merges it', async () => {
		const net = fakeFetch( [
			[ 'POST /git/refs', json( {}, 201 ) ],
			[ 'POST /pulls', json( { number: 7, html_url: 'u', node_id: 'PR_x' }, 201 ) ],
			[ 'PUT /pulls/7/merge', json( { message: 'Pull Request is not mergeable' }, 405 ) ],
			[ '/graphql', json( { errors: [ { message: 'Auto merge is not allowed for this repository' } ] } ) ],
		] );
		const out = await repo( net ).publish( publish );
		expect( out.merged ).toBe( 'open' );
		expect( out.note ).toMatch( /not mergeable.*Auto merge is not allowed/ );
	} );
} );
