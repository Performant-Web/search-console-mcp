// The Search Console API, for every property the service account can read.
// The property is a parameter of each call, and `allowed` is the gate: a
// site that is not in the credential's own list (sites.list) is refused
// before anything is asked about it.

import { googleApi, type Fetch, type GoogleApi } from '../google.js';
import { InvalidInput } from '../tool.js';

// The full scope, so sitemaps can be submitted once the service account is a
// Full user of a property. While it is Restricted, Google refuses writes.
const SCOPE = 'https://www.googleapis.com/auth/webmasters';
const WEBMASTERS = 'https://www.googleapis.com/webmasters/v3';
const INSPECT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
// How long the list of properties is trusted before it is read again.
const SITES_TTL = 5 * 60_000;

export interface SiteEntry {
	siteUrl: string;
	permissionLevel: string;
}

export interface SearchAnalyticsRow {
	keys?: string[];
	clicks: number;
	impressions: number;
	ctr: number;
	position: number;
}

export interface SearchAnalyticsResponse {
	rows?: SearchAnalyticsRow[];
	responseAggregationType?: string;
}

export interface SearchConsole {
	api: GoogleApi;
	// sites.list, as Google answered.
	sites(): Promise<SiteEntry[]>;
	// The same site string if the credential can read it; otherwise throws SiteRefused.
	allowed( siteUrl: unknown ): Promise<string>;
	site( siteUrl: string ): Promise<unknown>;
	searchAnalytics( siteUrl: string, body: Record<string, unknown> ): Promise<SearchAnalyticsResponse>;
	inspectUrl( siteUrl: string, inspectionUrl: string, languageCode?: string ): Promise<unknown>;
	sitemapsList( siteUrl: string, sitemapIndex?: string ): Promise<unknown>;
	sitemapsGet( siteUrl: string, feedpath: string ): Promise<unknown>;
	sitemapsSubmit( siteUrl: string, feedpath: string ): Promise<unknown>;
	sitemapsDelete( siteUrl: string, feedpath: string ): Promise<unknown>;
}

// A site the credential cannot read. Nothing was asked of Google about it.
export class SiteRefused extends InvalidInput {
	constructor( message: string ) {
		super( message );
		this.name = 'SiteRefused';
	}
}

// Per service account, so a long-running process and a Worker isolate both
// ask Google for the list at most once per SITES_TTL.
const listed = new Map<string, { at: number; sites: SiteEntry[] }>();

// For tests: forget every cached list.
export function forgetSites(): void {
	listed.clear();
}

export function searchConsole( { serviceAccountKey, fetcher = fetch, now = Date.now }: { serviceAccountKey: string; fetcher?: Fetch; now?: () => number } ): SearchConsole {
	const api = googleApi( { serviceAccountKey, scope: SCOPE, fetcher } );
	const base = ( siteUrl: string ): string => `${ WEBMASTERS }/sites/${ encodeURIComponent( siteUrl ) }`;

	async function sites( fresh = false ): Promise<SiteEntry[]> {
		const cached = listed.get( api.email );
		if ( ! fresh && cached && now() - cached.at < SITES_TTL ) {
			return cached.sites;
		}
		const answer = await api.call( 'GET', `${ WEBMASTERS }/sites`, 'sites.list' ) as { siteEntry?: SiteEntry[] };
		const entries = answer.siteEntry ?? [];
		listed.set( api.email, { at: now(), sites: entries } );
		return entries;
	}

	// An unverified property is in the list but cannot be read.
	const readable = ( entries: SiteEntry[] ): string[] => entries.filter( ( s ) => s.permissionLevel !== 'siteUnverifiedUser' ).map( ( s ) => s.siteUrl );

	return {
		api,
		sites: () => sites( true ),
		async allowed( siteUrl ) {
			if ( typeof siteUrl !== 'string' || ! siteUrl.trim() ) {
				throw new InvalidInput( 'siteUrl: required. Call sites to see the properties, then pass one exactly as listed (for example sc-domain:example.com or https://example.com/).' );
			}
			const wasCached = listed.has( api.email ) && now() - listed.get( api.email )!.at < SITES_TTL;
			let can = readable( await sites() );
			if ( ! can.includes( siteUrl ) && wasCached ) {
				// It may have been added since the list was read.
				can = readable( await sites( true ) );
			}
			if ( ! can.includes( siteUrl ) ) {
				throw new SiteRefused( `siteUrl: ${ JSON.stringify( siteUrl ) } is not a property this service account can read, so nothing was asked about it. ${ can.length ? `It can read: ${ can.join( ', ' ) }.` : 'It cannot read any property yet.' } To add one, make ${ api.email } a user of the property in Search Console (Settings, Users and permissions).` );
			}
			return siteUrl;
		},
		site: ( siteUrl ) => api.call( 'GET', base( siteUrl ), 'sites.get' ),
		searchAnalytics: ( siteUrl, body ) => api.call( 'POST', `${ base( siteUrl ) }/searchAnalytics/query`, 'searchanalytics.query', body ) as Promise<SearchAnalyticsResponse>,
		inspectUrl: ( siteUrl, inspectionUrl, languageCode ) => api.call( 'POST', INSPECT, 'urlInspection.index.inspect', { inspectionUrl, siteUrl, ...( languageCode ? { languageCode } : {} ) } ),
		sitemapsList: ( siteUrl, sitemapIndex ) => api.call( 'GET', `${ base( siteUrl ) }/sitemaps${ sitemapIndex ? `?sitemapIndex=${ encodeURIComponent( sitemapIndex ) }` : '' }`, 'sitemaps.list' ),
		sitemapsGet: ( siteUrl, feedpath ) => api.call( 'GET', `${ base( siteUrl ) }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.get' ),
		sitemapsSubmit: ( siteUrl, feedpath ) => api.call( 'PUT', `${ base( siteUrl ) }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.submit' ),
		sitemapsDelete: ( siteUrl, feedpath ) => api.call( 'DELETE', `${ base( siteUrl ) }/sitemaps/${ encodeURIComponent( feedpath ) }`, 'sitemaps.delete' ),
	};
}
