#!/usr/bin/env node
// bin/verify.mjs: make the service account an owner of a Search Console
// property by verifying the site itself, through Google's Site Verification
// API. For when Search Console's "Add user" answers "email not found" for a
// new service account (a Google-side bug seen since April 2026).
//
//   node bin/verify.mjs --key ~/Downloads/key.json --domain example.com
//       prints the DNS TXT record to add at the domain's DNS host; run it
//       again once the record is live and it completes the verification.
//   node bin/verify.mjs --key ~/Downloads/key.json --url https://example.com/
//       the same with the HTML meta tag, for a URL-prefix property.
//
// Needs the Site Verification API enabled in the key's Cloud project
// (APIs & Services → Library → "Site Verification API").

import { readFile } from 'node:fs/promises';
import process from 'node:process';

const SCOPE = 'https://www.googleapis.com/auth/siteverification';
const BASE = 'https://www.googleapis.com/siteVerification/v1';

function stop( message ) {
	process.stderr.write( `sitesignals verify: ${ message }\n` );
	process.exit( 1 );
}

function args() {
	const out = {};
	const argv = process.argv.slice( 2 );
	for ( let i = 0; i < argv.length; i++ ) {
		if ( argv[ i ].startsWith( '--' ) ) {
			out[ argv[ i ].slice( 2 ) ] = argv[ i + 1 ];
			i++;
		}
	}
	return out;
}

async function loadCore() {
	try {
		return await import( '../dist/core/index.js' );
	} catch ( error ) {
		if ( error.code === 'ERR_MODULE_NOT_FOUND' && String( error.message ).includes( 'dist' ) ) {
			stop( 'not built yet. In a clone of the repo, run: npm ci' );
		}
		throw error;
	}
}

const { key, domain, url } = args();
if ( ! key || ( ! domain && ! url ) ) {
	stop( 'usage: node bin/verify.mjs --key <service-account.json> (--domain example.com | --url https://example.com/)' );
}
const site = domain
	? { identifier: domain, type: 'INET_DOMAIN' }
	: { identifier: url, type: 'SITE' };
const method = domain ? 'DNS_TXT' : 'META';

const { googleApi } = await loadCore();
const api = googleApi( { serviceAccountKey: await readFile( key, 'utf8' ), scope: SCOPE } );

const token = await api.call( 'POST', `${ BASE }/token`, 'siteVerification.getToken', { site, verificationMethod: method } );
process.stdout.write( domain
	? `Add this TXT record at the DNS host for ${ domain } (name: @ or the bare domain):\n\n  ${ token.token }\n\n`
	: `Add this tag inside <head> on ${ url }:\n\n  ${ token.token }\n\n` );

try {
	const done = await api.call( 'POST', `${ BASE }/webResource?verificationMethod=${ method }`, 'siteVerification.insert', { site } );
	process.stdout.write( `Verified: ${ api.email } is now an owner of ${ done.site?.identifier ?? site.identifier }.\n` );
	// Owning a site and having it in the account's Search Console list are two
	// different things: sites.add puts it in the list that sites.list returns.
	const siteUrl = domain ? `sc-domain:${ domain }` : url;
	const console_ = googleApi( { serviceAccountKey: await readFile( key, 'utf8' ), scope: 'https://www.googleapis.com/auth/webmasters' } );
	await console_.call( 'PUT', `https://www.googleapis.com/webmasters/v3/sites/${ encodeURIComponent( siteUrl ) }`, 'sites.add' );
	process.stdout.write( `Added ${ siteUrl } to the account's Search Console properties; the sites tool lists it within five minutes (its cache).\n` );
} catch ( error ) {
	process.stdout.write( `Not verified yet: ${ error.message }\nAdd the record, wait for DNS (a few minutes), then run the same command again.\n` );
	process.exit( 2 );
}
