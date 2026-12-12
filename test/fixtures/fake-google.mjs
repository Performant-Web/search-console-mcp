// Loaded before bin/stdio.mjs in the tests (node --import): Google is
// answered here, so the program under test is the real one and nothing
// reaches the network. Every request is appended to FAKE_GOOGLE_LOG.

import { appendFileSync } from 'node:fs';
import process from 'node:process';

const json = ( body, status = 200 ) => new Response( JSON.stringify( body ), { status, headers: { 'Content-Type': 'application/json' } } );

const SITES = [
	{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteRestrictedUser' },
	{ siteUrl: 'https://shop.example.org/', permissionLevel: 'siteFullUser' },
];

globalThis.fetch = async ( input, init = {} ) => {
	const url = String( input );
	const method = init.method ?? 'GET';
	if ( process.env.FAKE_GOOGLE_LOG ) {
		appendFileSync( process.env.FAKE_GOOGLE_LOG, `${ method } ${ url }\n` );
	}
	if ( url === 'https://oauth2.googleapis.com/token' ) {
		return json( { access_token: 'google-token', expires_in: 3600, token_type: 'Bearer' } );
	}
	if ( url === 'https://www.googleapis.com/webmasters/v3/sites' ) {
		return json( { siteEntry: SITES } );
	}
	if ( url.endsWith( '/searchAnalytics/query' ) ) {
		const body = JSON.parse( init.body );
		return json( { rows: [ { keys: [ 'wp cron' ], clicks: 1, impressions: 9, ctr: 0.11, position: 4 } ], asked: body } );
	}
	if ( method === 'DELETE' && url.includes( '/sitemaps/' ) ) {
		return new Response( null, { status: 204 } );
	}
	return json( { error: { code: 404, message: `the test does not answer ${ method } ${ url }`, status: 'NOT_FOUND' } }, 404 );
};
