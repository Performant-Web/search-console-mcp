// The risk-gate decision (RISK.md). risk-gate.yml runs this file as it is on
// the PR's base commit, never the PR's own copy, so a PR cannot change the
// rules it is judged by.
//
//   low    -> pass
//   medium -> pass once `lead-approved` was added by an approver
//   high   -> pass once `mike-approved` was added by an approver (Mike)
//
// Approvers are the accounts in APPROVERS (Mike's; the lead acts through it).
// The Performant Agent bot is not one, so its labels never approve anything.
// `needs-human` forces high, and only an approver can take it off.
// A WordPress release bump (only readme.txt's "Tested up to" line, upwards)
// is low: it merges itself once the full matrix is green (WPORG.md, #124).

const DEPENDABOT = 'dependabot[bot]';
const DEPENDENCY_FILE = /(^|\/)(package(-lock)?\.json|composer\.(json|lock))$|^\.github\/workflows\//;

// Who added `name` last, or null if it was never added.
function lastAdder( events, name ) {
	const adds = events.filter( ( e ) => e.event === 'labeled' && e.label?.name === name );
	return adds.length ? adds[ adds.length - 1 ].actor?.login ?? null : null;
}

// True if `name` was last removed by someone who isn't an approver.
function removedByOther( events, name, approvers ) {
	const changes = events.filter( ( e ) => ( e.event === 'labeled' || e.event === 'unlabeled' ) && e.label?.name === name );
	const last = changes[ changes.length - 1 ];
	return last?.event === 'unlabeled' && ! approvers.includes( last.actor?.login );
}

// True when a readme.txt patch changes only its "Tested up to" line, to a
// newer version.
export function isTestedUpToBump( patch ) {
	if ( typeof patch !== 'string' ) {
		return false;
	}
	const changed = patch.split( '\n' ).filter( ( l ) => /^[+-]/.test( l ) && ! /^(\+\+\+|---)/.test( l ) );
	const from = changed.length === 2 && /^-Tested up to:\s*(\d+)\.(\d+)(\.\d+)?\s*$/.exec( changed[ 0 ] );
	const to = changed.length === 2 && /^\+Tested up to:\s*(\d+)\.(\d+)(\.\d+)?\s*$/.exec( changed[ 1 ] );
	if ( ! from || ! to ) {
		return false;
	}
	const [ a, b ] = [ [ +from[ 1 ], +from[ 2 ] ], [ +to[ 1 ], +to[ 2 ] ] ];
	return b[ 0 ] > a[ 0 ] || ( b[ 0 ] === a[ 0 ] && b[ 1 ] > a[ 1 ] );
}

export function decide( { labels, files, patches = {}, events, author, approvers } ) {
	const has = ( name ) => labels.includes( name );
	const needsHuman = has( 'needs-human' ) || removedByOther( events, 'needs-human', approvers );

	let tier;
	if ( has( 'risk:high' ) || needsHuman ) {
		tier = 'high';
	} else if ( has( 'risk:medium' ) ) {
		tier = 'medium';
	} else if ( has( 'risk:low' ) ) {
		tier = 'low';
	} else {
		tier = 'medium';
	}

	// The labeler reads .github/labeler.yml from the PR itself, so a PR that
	// changes anything under .github/ is high whatever its labels say.
	if ( files.some( ( f ) => f.startsWith( '.github/' ) ) ) {
		tier = 'high';
	}

	// Dependabot updates that only touch dependency files or workflow action
	// versions are routine: the lead reviews them (RISK.md).
	if ( author === DEPENDABOT && ! needsHuman && files.length && files.every( ( f ) => DEPENDENCY_FILE.test( f ) ) ) {
		tier = 'medium';
	}

	if ( ! needsHuman && files.length === 1 && files[ 0 ] === 'readme.txt' && isTestedUpToBump( patches[ 'readme.txt' ] ) ) {
		tier = 'low';
	}

	// Mike outranks the lead, so mike-approved also passes medium (as in the
	// factory and cm, factory#160). High needs mike-approved.
	const accepted = { medium: [ 'lead-approved', 'mike-approved' ], high: [ 'mike-approved' ] }[ tier ];
	if ( ! accepted ) {
		return { tier, ok: true, state: 'success', message: 'Low risk: no approval needed.' };
	}
	const waiting = tier === 'medium' ? "Medium risk: waiting for the lead's review (label lead-approved, or mike-approved)." : 'High risk: waiting for Mike (label mike-approved).';
	const present = accepted.filter( has );
	if ( ! present.length ) {
		return { tier, ok: false, state: 'pending', title: tier === 'medium' ? 'Waiting for the lead' : 'Waiting for Mike', message: waiting };
	}
	const approved = present.find( ( a ) => approvers.includes( lastAdder( events, a ) ) );
	if ( ! approved ) {
		return { tier, ok: false, state: 'failure', message: `${ present[ 0 ] } was added by '${ lastAdder( events, present[ 0 ] ) }', not ${ approvers.join( ' or ' ) }.` };
	}
	return { tier, ok: true, state: 'success', message: approved === 'mike-approved' ? 'Approved by Mike.' : 'Approved by the lead.' };
}

// The required check is the `risk-gate` commit status this posts (factory#305,
// DECISIONS row 82): pending (yellow) while waiting for an approval, success,
// or failure only for a real problem. The job fails only on failure.
export function exitCode( state ) {
	return state === 'success' || state === 'pending' ? 0 : 1;
}

// Only success, pending and failure: never neutral or skipped, which
// required checks treat as passing. GitHub caps descriptions at 140.
export const CONTEXT = 'risk-gate';
export function statusFor( r, targetUrl ) {
	const state = [ 'success', 'pending' ].includes( r.state ) ? r.state : 'failure';
	const text = String( r.title || r.message || state ).replace( /\s+/g, ' ' ).trim();
	return {
		state,
		context: CONTEXT,
		description: text.length > 140 ? `${ text.slice( 0, 139 ) }…` : text,
		...( targetUrl ? { target_url: targetUrl } : {} ),
	};
}

// Throws if GitHub refuses, so the job fails and "Deciding…" stays pending.
async function postStatus( sha, body ) {
	const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/statuses/${ sha }`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
		body: JSON.stringify( body ),
	} );
	if ( ! res.ok ) {
		throw new Error( `POST statuses/${ sha }: ${ res.status } ${ await res.text() }` );
	}
}

async function api( path ) {
	const out = [];
	for ( let page = 1; ; page++ ) {
		const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/${ path }${ path.includes( '?' ) ? '&' : '?' }per_page=100&page=${ page }`, {
			headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
		} );
		if ( ! res.ok ) {
			throw new Error( `GET ${ path }: ${ res.status } ${ await res.text() }` );
		}
		const items = await res.json();
		out.push( ...items );
		if ( items.length < 100 ) {
			return out;
		}
	}
}

async function main() {
	const { PR, AUTHOR, APPROVERS, GITHUB_STEP_SUMMARY, HEAD_SHA, GITHUB_SERVER_URL, GITHUB_RUN_ID, RISK_GATE_POSTED } = process.env;
	const [ labels, changed, events ] = await Promise.all( [
		api( `issues/${ PR }/labels` ).then( ( l ) => l.map( ( x ) => x.name ) ),
		api( `pulls/${ PR }/files` ),
		api( `issues/${ PR }/events` ),
	] );
	const files = changed.map( ( x ) => x.filename );
	const patches = Object.fromEntries( changed.filter( ( x ) => typeof x.patch === 'string' ).map( ( x ) => [ x.filename, x.patch ] ) );
	const r = decide( { labels, files, patches, events, author: AUTHOR, approvers: APPROVERS.split( ',' ).map( ( s ) => s.trim() ).filter( Boolean ) } );
	console.log( `Risk tier: ${ r.tier }` );
	const { appendFileSync } = await import( 'node:fs' );
	if ( GITHUB_STEP_SUMMARY ) {
		appendFileSync( GITHUB_STEP_SUMMARY, `### Risk tier: ${ r.tier }\n\n${ r.message }\n` );
	}
	const status = statusFor( r, GITHUB_RUN_ID ? `${ GITHUB_SERVER_URL || 'https://github.com' }/${ process.env.REPO }/actions/runs/${ GITHUB_RUN_ID }` : '' );
	await postStatus( HEAD_SHA, status );
	if ( RISK_GATE_POSTED ) {
		appendFileSync( RISK_GATE_POSTED, `${ status.state }\n` );
	}
	console.log( `Posted ${ CONTEXT }: ${ status.state } (${ status.description })` );
	process.exitCode = exitCode( status.state );
	if ( status.state === 'success' ) {
		console.log( r.message );
	} else if ( status.state === 'pending' ) {
		console.log( `::notice::${ r.message }` );
	} else {
		console.log( `::error::${ r.message }` );
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
