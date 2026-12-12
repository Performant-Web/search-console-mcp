// The Search Console tools. Seven are API methods and take those methods'
// own request fields, plus `sites`, which lists the properties. Three
// conveniences (compare_periods, page_history, top_movers) are a few
// search_analytics calls joined together. Every tool but `sites` takes
// siteUrl, and a site the credential cannot read is refused.

import { addDays, daysBetween, settledDate } from '../dates.js';
import { InvalidInput, date, enumOf, httpUrl, integer, known, oneOf, text, type Tool } from '../tool.js';
import type { SearchConsole } from './client.js';
import { compareRows, movers, previousPeriod, type Period } from './compare.js';

const DIMENSIONS = [ 'date', 'query', 'page', 'country', 'device', 'searchAppearance', 'hour' ];
const TYPES = [ 'web', 'image', 'video', 'news', 'discover', 'googleNews' ];
const AGGREGATIONS = [ 'auto', 'byPage', 'byProperty', 'byNewsShowcasePanel' ];
const DATA_STATES = [ 'final', 'all', 'hourly_all' ];
const OPERATORS = [ 'contains', 'equals', 'notContains', 'notEquals', 'includingRegex', 'excludingRegex' ];
const FILTER_DIMENSIONS = [ 'query', 'page', 'country', 'device', 'searchAppearance' ];
// What two periods can be joined on: a date never matches across periods.
const COMPARE_DIMENSIONS = [ 'query', 'page', 'country', 'device', 'searchAppearance' ];

const LIMITS = 'Limits: Search Console keeps about 16 months; the newest two days are usually incomplete; queries asked by very few people are withheld, so rows by query add up to less than the totals.';
const SITE = 'siteUrl is one of the properties the sites tool lists, written exactly as listed.';
const TOP_ROWS = 'Each period is its own top rows by clicks, so something missing from one period (null) either had no impressions or fell below rowLimit there.';

const siteUrl = { type: 'string', description: 'The property, exactly as the sites tool lists it: sc-domain:example.com or https://example.com/.' };

const filterGroups = {
	type: 'array',
	description: 'Filters. Every filter in a group must match.',
	items: {
		type: 'object',
		additionalProperties: false,
		required: [ 'filters' ],
		properties: {
			groupType: enumOf( [ 'and' ] ),
			filters: {
				type: 'array',
				items: {
					type: 'object',
					additionalProperties: false,
					required: [ 'dimension', 'expression' ],
					properties: {
						dimension: enumOf( FILTER_DIMENSIONS ),
						operator: { ...enumOf( OPERATORS ), description: 'Default equals. The regex operators use RE2 syntax.' },
						expression: { type: 'string', description: 'A page is its full URL; a country is its three-letter code (usa); a device is DESKTOP, MOBILE or TABLET.' },
					},
				},
			},
		},
	},
};
const typeField = { ...enumOf( TYPES ), description: 'Which search results. Default web.' };
const dataStateField = { ...enumOf( DATA_STATES ), description: 'final (default) leaves out days still being counted; all includes them.' };

function filters( value: unknown ): unknown[] {
	if ( ! Array.isArray( value ) ) {
		throw new InvalidInput( 'dimensionFilterGroups: must be an array of { groupType, filters }.' );
	}
	return value.map( ( group: unknown, g ) => {
		const at = `dimensionFilterGroups[${ g }]`;
		if ( ! group || typeof group !== 'object' || Array.isArray( group ) ) {
			throw new InvalidInput( `${ at }: must be an object { groupType, filters }.` );
		}
		const { groupType, filters: list, ...rest } = group as Record<string, unknown>;
		if ( Object.keys( rest ).length ) {
			throw new InvalidInput( `${ at }.${ Object.keys( rest )[ 0 ] }: not a field. Fields: groupType, filters.` );
		}
		if ( ! Array.isArray( list ) || list.length === 0 ) {
			throw new InvalidInput( `${ at }.filters: must be a non-empty array of { dimension, operator, expression }.` );
		}
		return {
			// Google only has "and".
			groupType: groupType === undefined ? 'and' : oneOf( groupType, [ 'and' ], `${ at }.groupType` ),
			filters: list.map( ( filter: unknown, f ) => {
				const where = `${ at }.filters[${ f }]`;
				if ( ! filter || typeof filter !== 'object' || Array.isArray( filter ) ) {
					throw new InvalidInput( `${ where }: must be an object { dimension, operator, expression }.` );
				}
				const { dimension, operator, expression, ...more } = filter as Record<string, unknown>;
				if ( Object.keys( more ).length ) {
					throw new InvalidInput( `${ where }.${ Object.keys( more )[ 0 ] }: not a field. Fields: dimension, operator, expression.` );
				}
				return {
					dimension: oneOf( dimension, FILTER_DIMENSIONS, `${ where }.dimension` ),
					operator: operator === undefined ? 'equals' : oneOf( operator, OPERATORS, `${ where }.operator` ),
					expression: text( expression, `${ where }.expression` ),
				};
			} ),
		};
	} );
}

function dimensions( value: unknown, allowed: string[] ): string[] {
	if ( ! Array.isArray( value ) ) {
		throw new InvalidInput( 'dimensions: must be an array, for example ["page","query"].' );
	}
	const dims = value.map( ( d, i ) => oneOf( d, allowed, `dimensions[${ i }]` ) );
	if ( new Set( dims ).size !== dims.length ) {
		throw new InvalidInput( 'dimensions: each dimension can be listed once.' );
	}
	return dims;
}

// The dates of a request: endDate defaults to two days ago, startDate to
// `days` days ending on endDate.
function period( args: Record<string, unknown>, now: number, days: number ): Period {
	const endDate = args.endDate === undefined ? settledDate( now ) : date( args.endDate, 'endDate' );
	const startDate = args.startDate === undefined ? addDays( endDate, -( days - 1 ) ) : date( args.startDate, 'startDate' );
	if ( startDate > endDate ) {
		throw new InvalidInput( `startDate: ${ startDate } is after endDate ${ endDate }.` );
	}
	return { startDate, endDate };
}

// The fields every query shares, checked, with the ones left out filled in.
function shared( args: Record<string, unknown>, rowLimit: number ): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	body.type = args.type === undefined ? 'web' : oneOf( args.type, TYPES, 'type' );
	if ( args.aggregationType !== undefined ) {
		body.aggregationType = oneOf( args.aggregationType, AGGREGATIONS, 'aggregationType' );
	}
	if ( args.dataState !== undefined ) {
		body.dataState = oneOf( args.dataState, DATA_STATES, 'dataState' );
	}
	body.rowLimit = args.rowLimit === undefined ? rowLimit : integer( args.rowLimit, 'rowLimit', 1, 25000 );
	if ( args.dimensionFilterGroups !== undefined ) {
		body.dimensionFilterGroups = filters( args.dimensionFilterGroups );
	}
	return body;
}

const QUERY_FIELDS = [ 'siteUrl', 'startDate', 'endDate', 'dimensions', 'type', 'dimensionFilterGroups', 'aggregationType', 'rowLimit', 'startRow', 'dataState' ];

// Checks a searchanalytics.query request body and fills the fields left out.
// Errors name the field as Google names it.
export function searchAnalyticsBody( args: Record<string, unknown>, now: number ): Record<string, unknown> {
	known( args, QUERY_FIELDS, 'search_analytics' );
	const body: Record<string, unknown> = { ...period( args, now, 28 ) };
	if ( args.dimensions !== undefined ) {
		body.dimensions = dimensions( args.dimensions, DIMENSIONS );
	}
	Object.assign( body, shared( args, 1000 ) );
	if ( args.startRow !== undefined ) {
		body.startRow = integer( args.startRow, 'startRow', 0, Number.MAX_SAFE_INTEGER );
	}
	return body;
}

const pageFilter = ( page: string ): unknown[] => [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: page } ] } ];

export function tools( sc: SearchConsole, { allowWrites }: { allowWrites: boolean } ): { tools: Tool[]; off: Record<string, string> } {
	const all: Tool[] = [
		{
			name: 'sites',
			description: 'The Search Console properties this deployment can read (sites.list), each with its permission level: siteRestrictedUser can only read; siteFullUser and siteOwner can also submit sitemaps; siteUnverifiedUser cannot be read. Call this first: every other tool takes one of these as siteUrl, and refuses any other site.',
			inputSchema: { type: 'object', additionalProperties: false, properties: {} },
			async run( args ) {
				known( args, [], 'sites' );
				return { siteEntry: await sc.sites() };
			},
		},
		{
			name: 'search_analytics',
			description: `Search Console performance numbers (searchanalytics.query): clicks, impressions, CTR and average position, grouped by any of date, query, page, country, device, searchAppearance. The fields are the API's own request body. Left out: endDate is two days ago, startDate is 27 days before endDate, type is web, rowLimit is 1000. Page through results with startRow (rowLimit at most 25000); an answer with fewer rows than rowLimit is the last page. ${ LIMITS } ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl' ],
				properties: {
					siteUrl,
					startDate: { type: 'string', description: 'First day, YYYY-MM-DD (Pacific time, as Search Console counts days).' },
					endDate: { type: 'string', description: 'Last day, YYYY-MM-DD, included.' },
					dimensions: { type: 'array', items: enumOf( DIMENSIONS ), description: 'Group by these, in this order. Leave out for one row of totals.' },
					type: typeField,
					dimensionFilterGroups: filterGroups,
					aggregationType: { ...enumOf( AGGREGATIONS ), description: 'auto (default), byPage or byProperty. byProperty cannot be combined with the page dimension or a page filter.' },
					rowLimit: { type: 'integer', minimum: 1, maximum: 25000, description: 'Rows to return. Default 1000.' },
					startRow: { type: 'integer', minimum: 0, description: 'Zero-based row to start from, for paging.' },
					dataState: dataStateField,
				},
			},
			async run( args, now ) {
				const body = searchAnalyticsBody( args, now );
				return sc.searchAnalytics( await sc.allowed( args.siteUrl ), body );
			},
		},
		{
			name: 'compare_periods',
			description: `Two periods side by side: search_analytics run once per period and joined on the dimensions, with the change in clicks, impressions, CTR and position for each row. Left out: dimensions is ["query"], the period is the 28 days ending two days ago, and it is compared with the same number of days just before it. ${ TOP_ROWS } ${ LIMITS } ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl' ],
				properties: {
					siteUrl,
					dimensions: { type: 'array', items: enumOf( COMPARE_DIMENSIONS ), description: 'What each row is. Default ["query"].' },
					startDate: { type: 'string', description: 'First day of the period, YYYY-MM-DD.' },
					endDate: { type: 'string', description: 'Last day of the period, YYYY-MM-DD, included.' },
					compareStartDate: { type: 'string', description: 'First day of the period to compare with. Give both compare dates or neither.' },
					compareEndDate: { type: 'string', description: 'Last day of the period to compare with, included.' },
					type: typeField,
					dimensionFilterGroups: filterGroups,
					aggregationType: enumOf( AGGREGATIONS ),
					rowLimit: { type: 'integer', minimum: 1, maximum: 25000, description: 'Rows to read from each period. Default 250.' },
					dataState: dataStateField,
				},
			},
			async run( args, now ) {
				known( args, [ 'siteUrl', 'dimensions', 'startDate', 'endDate', 'compareStartDate', 'compareEndDate', 'type', 'dimensionFilterGroups', 'aggregationType', 'rowLimit', 'dataState' ], 'compare_periods' );
				const current = period( args, now, 28 );
				if ( ( args.compareStartDate === undefined ) !== ( args.compareEndDate === undefined ) ) {
					throw new InvalidInput( 'compareStartDate, compareEndDate: give both or neither.' );
				}
				const previous = args.compareStartDate === undefined
					? previousPeriod( current )
					: { startDate: date( args.compareStartDate, 'compareStartDate' ), endDate: date( args.compareEndDate, 'compareEndDate' ) };
				if ( previous.startDate > previous.endDate ) {
					throw new InvalidInput( `compareStartDate: ${ previous.startDate } is after compareEndDate ${ previous.endDate }.` );
				}
				const dims = args.dimensions === undefined ? [ 'query' ] : dimensions( args.dimensions, COMPARE_DIMENSIONS );
				if ( dims.length === 0 ) {
					throw new InvalidInput( 'dimensions: at least one. For totals, call search_analytics once per period.' );
				}
				const rest = { dimensions: dims, ...shared( args, 250 ) };
				const site = await sc.allowed( args.siteUrl );
				const [ now_, then ] = await Promise.all( [ sc.searchAnalytics( site, { ...current, ...rest } ), sc.searchAnalytics( site, { ...previous, ...rest } ) ] );
				return { dimensions: dims, current, previous, rows: compareRows( now_.rows ?? [], then.rows ?? [] ) };
			},
		},
		{
			name: 'page_history',
			description: `One page over time: its clicks, impressions, CTR and position for each day, its totals for the range, and its top queries. Three search_analytics calls filtered to the page. Left out: the range is the 90 days ending two days ago, and queries is 10. A day the page had no impressions has no row. ${ LIMITS } ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl', 'page' ],
				properties: {
					siteUrl,
					page: { type: 'string', description: 'The full URL of the page, as Search Console reports it.' },
					startDate: { type: 'string', description: 'First day, YYYY-MM-DD.' },
					endDate: { type: 'string', description: 'Last day, YYYY-MM-DD, included.' },
					queries: { type: 'integer', minimum: 0, maximum: 1000, description: 'How many of the page\'s top queries to include. Default 10; 0 for none.' },
					type: typeField,
					dataState: dataStateField,
				},
			},
			async run( args, now ) {
				known( args, [ 'siteUrl', 'page', 'startDate', 'endDate', 'queries', 'type', 'dataState' ], 'page_history' );
				const page = httpUrl( args.page, 'page' );
				const range = period( args, now, 90 );
				const top = args.queries === undefined ? 10 : integer( args.queries, 'queries', 0, 1000 );
				const { rowLimit: _, ...rest } = shared( args, 1 );
				const base = { ...range, ...rest, dimensionFilterGroups: pageFilter( page ) };
				const site = await sc.allowed( args.siteUrl );
				const [ days, totals, queries ] = await Promise.all( [
					sc.searchAnalytics( site, { ...base, dimensions: [ 'date' ], rowLimit: Math.max( 1, daysBetween( range.startDate, range.endDate ) ) } ),
					sc.searchAnalytics( site, { ...base, rowLimit: 1 } ),
					top ? sc.searchAnalytics( site, { ...base, dimensions: [ 'query' ], rowLimit: top } ) : Promise.resolve( { rows: [] } ),
				] );
				const total = totals.rows?.[ 0 ];
				return {
					page,
					...range,
					totals: total ? { clicks: total.clicks, impressions: total.impressions, ctr: total.ctr, position: total.position } : { clicks: 0, impressions: 0, ctr: 0, position: 0 },
					days: ( days.rows ?? [] ).map( ( r ) => ( { date: r.keys?.[ 0 ] ?? '', clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position } ) ).sort( ( a, b ) => ( a.date < b.date ? -1 : 1 ) ),
					queries: ( queries.rows ?? [] ).map( ( r ) => ( { query: r.keys?.[ 0 ] ?? '', clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position } ) ),
				};
			},
		},
		{
			name: 'top_movers',
			description: `What gained and what lost the most: the last days against the same number of days before them, for pages or for queries, by clicks or by impressions. Two search_analytics calls. Left out: dimension is page, days is 7, the period ends two days ago, metric is clicks, limit is 10. ${ TOP_ROWS } ${ LIMITS } ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl' ],
				properties: {
					siteUrl,
					dimension: { ...enumOf( [ 'page', 'query' ] ), description: 'What moved. Default page.' },
					days: { type: 'integer', minimum: 1, maximum: 180, description: 'Length of each period in days. Default 7.' },
					endDate: { type: 'string', description: 'Last day of the newer period, YYYY-MM-DD. Default two days ago.' },
					metric: { ...enumOf( [ 'clicks', 'impressions' ] ), description: 'What to rank the change by. Default clicks.' },
					limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many gainers and how many losers. Default 10.' },
					type: typeField,
					dimensionFilterGroups: filterGroups,
					rowLimit: { type: 'integer', minimum: 1, maximum: 25000, description: 'Rows to read from each period. Default 1000.' },
					dataState: dataStateField,
				},
			},
			async run( args, now ) {
				known( args, [ 'siteUrl', 'dimension', 'days', 'endDate', 'metric', 'limit', 'type', 'dimensionFilterGroups', 'rowLimit', 'dataState' ], 'top_movers' );
				const dimension = args.dimension === undefined ? 'page' : oneOf( args.dimension, [ 'page', 'query' ], 'dimension' );
				const days = args.days === undefined ? 7 : integer( args.days, 'days', 1, 180 );
				const metric = ( args.metric === undefined ? 'clicks' : oneOf( args.metric, [ 'clicks', 'impressions' ], 'metric' ) ) as 'clicks' | 'impressions';
				const limit = args.limit === undefined ? 10 : integer( args.limit, 'limit', 1, 100 );
				const current = period( { endDate: args.endDate }, now, days );
				const previous = previousPeriod( current );
				const rest = { dimensions: [ dimension ], ...shared( args, 1000 ) };
				const site = await sc.allowed( args.siteUrl );
				const [ now_, then ] = await Promise.all( [ sc.searchAnalytics( site, { ...current, ...rest } ), sc.searchAnalytics( site, { ...previous, ...rest } ) ] );
				return { dimension, metric, current, previous, ...movers( compareRows( now_.rows ?? [], then.rows ?? [] ), metric, limit ) };
			},
		},
		{
			name: 'inspect_url',
			description: `What Google's index knows about one URL of a property (urlInspection.index.inspect): index verdict and coverage state, the canonical Google chose and the one the page declares, last crawl time and how it was fetched, robots.txt state, referring URLs and sitemaps, and rich results found. It reports the indexed version, not a live test. Limits: about 2,000 inspections a day and 600 a minute per property. "Request indexing" is not in the API: that button exists only in the Search Console website. ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl', 'inspectionUrl' ],
				properties: {
					siteUrl,
					inspectionUrl: { type: 'string', description: 'The full URL to inspect. It must belong to the property.' },
					languageCode: { type: 'string', description: 'Language of the messages in the answer, as BCP-47 (default en-US).' },
				},
			},
			async run( args ) {
				known( args, [ 'siteUrl', 'inspectionUrl', 'languageCode' ], 'inspect_url' );
				const url = httpUrl( args.inspectionUrl, 'inspectionUrl' );
				const language = args.languageCode === undefined ? undefined : text( args.languageCode, 'languageCode' );
				return sc.inspectUrl( await sc.allowed( args.siteUrl ), url, language );
			},
		},
		{
			name: 'sitemaps_list',
			description: `The sitemaps submitted for a property (sitemaps.list), with when each was last submitted and downloaded, warnings, errors and how many URLs it holds. ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl' ],
				properties: { siteUrl, sitemapIndex: { type: 'string', description: 'The URL of a sitemap index, to list only the sitemaps inside it.' } },
			},
			async run( args ) {
				known( args, [ 'siteUrl', 'sitemapIndex' ], 'sitemaps_list' );
				const index = args.sitemapIndex === undefined ? undefined : text( args.sitemapIndex, 'sitemapIndex' );
				return sc.sitemapsList( await sc.allowed( args.siteUrl ), index );
			},
		},
		{
			name: 'sitemaps_get',
			description: `One submitted sitemap (sitemaps.get): last submitted and downloaded, whether it is still being processed, warnings, errors and URL counts. ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl', 'feedpath' ],
				properties: { siteUrl, feedpath: { type: 'string', description: 'The full URL of the sitemap, for example https://example.com/sitemap.xml.' } },
			},
			async run( args ) {
				known( args, [ 'siteUrl', 'feedpath' ], 'sitemaps_get' );
				const feedpath = text( args.feedpath, 'feedpath' );
				return sc.sitemapsGet( await sc.allowed( args.siteUrl ), feedpath );
			},
		},
		{
			name: 'sitemaps_submit',
			write: true,
			description: `Submit a sitemap for a property (sitemaps.submit). This changes Search Console: it refuses to run unless confirm is true, and Google refuses it unless the service account is a Full user of the property. ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl', 'feedpath' ],
				properties: {
					siteUrl,
					feedpath: { type: 'string', description: 'The full URL of the sitemap to submit.' },
					confirm: { type: 'boolean', description: 'Must be true for the submission to happen. Ask the person first.' },
				},
			},
			async run( args ) {
				known( args, [ 'siteUrl', 'feedpath', 'confirm' ], 'sitemaps_submit' );
				const feedpath = text( args.feedpath, 'feedpath' );
				const site = await sc.allowed( args.siteUrl );
				await sc.sitemapsSubmit( site, feedpath );
				return { siteUrl: site, submitted: feedpath };
			},
		},
		{
			name: 'sitemaps_delete',
			write: true,
			destructive: true,
			description: `Remove a sitemap from a property's list (sitemaps.delete). It does not delete the file from the site. This changes Search Console: it refuses to run unless confirm is true, and Google refuses it unless the service account is a Full user of the property. ${ SITE }`,
			inputSchema: {
				type: 'object',
				additionalProperties: false,
				required: [ 'siteUrl', 'feedpath' ],
				properties: {
					siteUrl,
					feedpath: { type: 'string', description: 'The full URL of the sitemap to remove.' },
					confirm: { type: 'boolean', description: 'Must be true for the removal to happen. Ask the person first.' },
				},
			},
			async run( args ) {
				known( args, [ 'siteUrl', 'feedpath', 'confirm' ], 'sitemaps_delete' );
				const feedpath = text( args.feedpath, 'feedpath' );
				const site = await sc.allowed( args.siteUrl );
				await sc.sitemapsDelete( site, feedpath );
				return { siteUrl: site, deleted: feedpath };
			},
		},
		{
			name: 'site_info',
			description: `One property and the permission level the service account has on it (sites.get): siteRestrictedUser can only read; siteFullUser and siteOwner can also submit sitemaps. ${ SITE }`,
			inputSchema: { type: 'object', additionalProperties: false, required: [ 'siteUrl' ], properties: { siteUrl } },
			async run( args ) {
				known( args, [ 'siteUrl' ], 'site_info' );
				return sc.site( await sc.allowed( args.siteUrl ) );
			},
		},
	];

	if ( allowWrites ) {
		return { tools: all, off: {} };
	}
	// Removing is off unless the deployment says ALLOW_WRITES=true.
	return {
		tools: all.filter( ( t ) => ! t.destructive ),
		off: Object.fromEntries( all.filter( ( t ) => t.destructive ).map( ( t ) => [ t.name, `${ t.name } is switched off in this deployment and was not run. Whoever runs the deployment can switch it on with ALLOW_WRITES=true.` ] ) ),
	};
}
