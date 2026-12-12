// The data repo, through a GitHub App installed on it. Web Crypto and fetch
// only. The token is asked for one repo and two permissions (contents and
// pull requests), whatever else the App may be allowed.

import type { Fetch } from '../google';
import { b64url, pemToPkcs8, utf8 } from '../keys';

const API = 'https://api.github.com';

const headers = ( auth: string ): Record<string, string> => ( {
	Accept: 'application/vnd.github+json',
	Authorization: `Bearer ${ auth }`,
	'User-Agent': 'search-console-mcp',
	'X-GitHub-Api-Version': '2022-11-28',
} );

export class GitHubError extends Error {
	constructor( readonly status: number, message: string ) {
		super( message );
		this.name = 'GitHubError';
	}
}

async function fail( res: Response, what: string ): Promise<GitHubError> {
	let message = res.statusText;
	try {
		message = ( await res.json() as { message?: string } ).message || message;
	} catch {
		// Not JSON: keep the status text.
	}
	return new GitHubError( res.status, `${ what }: GitHub answered ${ res.status }: ${ message }` );
}

export async function appJwt( { appId, privateKey, now = Date.now() }: { appId: string; privateKey: string; now?: number } ): Promise<string> {
	const key = await crypto.subtle.importKey( 'pkcs8', pemToPkcs8( privateKey ), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [ 'sign' ] );
	const iat = Math.floor( now / 1000 ) - 60; // allow for clock drift
	const head = b64url( utf8( JSON.stringify( { alg: 'RS256', typ: 'JWT' } ) ) );
	const payload = b64url( utf8( JSON.stringify( { iat, exp: iat + 540, iss: String( appId ) } ) ) );
	const sig = await crypto.subtle.sign( 'RSASSA-PKCS1-v1_5', key, utf8( `${ head }.${ payload }` ) );
	return `${ head }.${ payload }.${ b64url( new Uint8Array( sig ) ) }`;
}

export function splitRepo( dataRepo: string ): { owner: string; repo: string } {
	const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec( dataRepo.trim() );
	if ( ! m ) {
		throw new Error( `DATA_REPO must be "owner/repo", got "${ dataRepo }"` );
	}
	return { owner: m[ 1 ]!, repo: m[ 2 ]! };
}

export async function installationToken( { jwt, owner, repo, fetcher = fetch }: { jwt: string; owner: string; repo: string; fetcher?: Fetch } ): Promise<string> {
	const inst = await fetcher( `${ API }/repos/${ owner }/${ repo }/installation`, { headers: headers( jwt ) } );
	if ( ! inst.ok ) {
		throw await fail( inst, `the GitHub App's installation on ${ owner }/${ repo }` );
	}
	const { id } = await inst.json() as { id: number };
	const tok = await fetcher( `${ API }/app/installations/${ id }/access_tokens`, {
		method: 'POST',
		headers: { ...headers( jwt ), 'Content-Type': 'application/json' },
		body: JSON.stringify( { repositories: [ repo ], permissions: { contents: 'write', pull_requests: 'write' } } ),
	} );
	if ( ! tok.ok ) {
		throw await fail( tok, 'installation token' );
	}
	return ( await tok.json() as { token: string } ).token;
}

export interface RepoState {
	head: string;
	tree: string;
	// Names directly inside the folder asked about; empty when it does not exist.
	entries: string[];
}

export interface DataRepo {
	state( dir: string ): Promise<RepoState>;
	// Returns null when the files change nothing.
	commit( state: RepoState, files: Record<string, string>, message: string ): Promise<string | null>;
	publish( input: { branch: string; sha: string; title: string; body: string } ): Promise<{ number: number; url: string; merged: 'merged' | 'auto-merge' | 'open'; note?: string }>;
}

export function dataRepo( { token, owner, repo, branch = 'main', fetcher = fetch, sleep = ( ms: number ) => new Promise<void>( ( r ) => setTimeout( r, ms ) ) }: {
	token: string; owner: string; repo: string; branch?: string; fetcher?: Fetch; sleep?: ( ms: number ) => Promise<void>;
} ): DataRepo {
	const base = `${ API }/repos/${ owner }/${ repo }`;

	async function rest( method: string, url: string, what: string, body?: unknown ): Promise<Response> {
		return fetcher( url, {
			method,
			headers: { ...headers( token ), ...( body === undefined ? {} : { 'Content-Type': 'application/json' } ) },
			...( body === undefined ? {} : { body: JSON.stringify( body ) } ),
		} ).catch( ( e: Error ) => {
			throw new GitHubError( 0, `${ what }: ${ e.message }` );
		} );
	}

	async function json<T>( method: string, url: string, what: string, body?: unknown ): Promise<T> {
		const res = await rest( method, url, what, body );
		if ( ! res.ok ) {
			throw await fail( res, what );
		}
		return await res.json() as T;
	}

	async function graphql<T>( query: string, variables: Record<string, unknown>, what: string ): Promise<T> {
		const body = await json<{ data?: T; errors?: { message: string }[] }>( 'POST', `${ API }/graphql`, what, { query, variables } );
		if ( body.errors?.length || ! body.data ) {
			throw new GitHubError( 200, `${ what }: ${ body.errors?.map( ( e ) => e.message ).join( '; ' ) || 'no data' }` );
		}
		return body.data;
	}

	return {
		// One request: the branch's head and tree, and what is already in the folder.
		async state( dir ) {
			const data = await graphql<{ repository: {
				ref: { target: { oid: string; tree?: { oid: string } } } | null;
				object: { entries?: { name: string }[] } | null;
			} | null }>(
				'query($owner:String!,$repo:String!,$ref:String!,$expr:String!){repository(owner:$owner,name:$repo){ref(qualifiedName:$ref){target{oid ... on Commit{tree{oid}}}} object(expression:$expr){... on Tree{entries{name}}}}}',
				{ owner, repo, ref: `refs/heads/${ branch }`, expr: `${ branch }:${ dir }` },
				`reading ${ owner }/${ repo }`,
			);
			const target = data.repository?.ref?.target;
			if ( ! target?.tree ) {
				throw new GitHubError( 404, `${ owner }/${ repo } has no branch "${ branch }" this App can read` );
			}
			return { head: target.oid, tree: target.tree.oid, entries: ( data.repository?.object?.entries ?? [] ).map( ( e ) => e.name ) };
		},

		async commit( state, files, message ) {
			const tree = await json<{ sha: string }>( 'POST', `${ base }/git/trees`, 'writing the files', {
				base_tree: state.tree,
				tree: Object.entries( files ).map( ( [ path, content ] ) => ( { path, mode: '100644', type: 'blob', content } ) ),
			} );
			if ( tree.sha === state.tree ) {
				return null;
			}
			const commit = await json<{ sha: string }>( 'POST', `${ base }/git/commits`, 'creating the commit', { message, tree: tree.sha, parents: [ state.head ] } );
			return commit.sha;
		},

		async publish( { branch: name, sha, title, body } ) {
			await json( 'POST', `${ base }/git/refs`, `creating branch ${ name }`, { ref: `refs/heads/${ name }`, sha } );
			const pr = await json<{ number: number; html_url: string; node_id: string }>( 'POST', `${ base }/pulls`, 'opening the pull request', { title, body, head: name, base: branch } );
			const out = { number: pr.number, url: pr.html_url };
			// GitHub works out whether a new pull request can merge a moment
			// after it opens, so the first try may be refused: try twice.
			let refusal = '';
			for ( let attempt = 0; attempt < 2; attempt++ ) {
				if ( attempt ) {
					await sleep( 3000 );
				}
				const res = await rest( 'PUT', `${ base }/pulls/${ pr.number }/merge`, 'merging the pull request', { merge_method: 'squash', commit_title: `${ title } (#${ pr.number })` } );
				if ( res.ok ) {
					// Tidy up; a branch GitHub already deleted answers 422, which is fine.
					await rest( 'DELETE', `${ base }/git/refs/heads/${ name }`, 'deleting the merged branch' );
					return { ...out, merged: 'merged' };
				}
				refusal = ( await fail( res, 'merging the pull request' ) ).message;
			}
			// The repo has checks to wait for: let GitHub merge when they pass.
			try {
				await graphql( 'mutation($id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH}){clientMutationId}}', { id: pr.node_id }, 'turning on auto-merge' );
				return { ...out, merged: 'auto-merge', note: refusal };
			} catch ( e ) {
				return { ...out, merged: 'open', note: `${ refusal }; ${ ( e as Error ).message }` };
			}
		},
	};
}
