// The tools: each one is a Search Console API method, taking that method's
// own request fields. Thin pass-through: fields are validated, defaults apply
// only to fields left out, and Google's answer goes back as it came. The
// property is never a parameter; it is the deployment's SITE_URL.

import type { Google } from '../google';
import { addDays, dataDate } from '../pull/plan';

export interface Tool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	// A write tool refuses to run without `confirm: true`.
	write?: boolean;
	run( args: Record<string, unknown>, google: Google, now: number ): Promise<unknown>;
}

// A request the tool refuses before anything is sent to Google.
export class InvalidInput extends Error {
	constructor( message: string ) {
		super( message );
		this.name = 'InvalidInput';
	}
}

const DIMENSIONS = [ 'date', 'query', 'page', 'country', 'device', 'searchAppearance', 'hour' ];
const TYPES = [ 'web', 'image', 'video', 'news', 'discover', 'googleNews' ];
const AGGREGATIONS = [ 'auto', 'byPage', 'byProperty', 'byNewsShowcasePanel' ];
const DATA_STATES = [ 'final', 'all', 'hourly_all' ];
const OPERATORS = [ 'contains', 'equals', 'notContains', 'notEquals', 'includingRegex', 'excludingRegex' ];
const FILTER_DIMENSIONS = [ 'query', 'page', 'country', 'device', 'searchAppearance' ];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const LIMITS = 'Limits: Search Console keeps about 16 months; the newest two days are usually incomplete; queries asked by very few people are withheld, so rows by query add up to less than the totals.';
const PROPERTY = 'The property is fixed by this deployment and cannot be passed.';

function known( args: Record<string, unknown>, fields: string[], tool: string ): void {
	for ( const key of Object.keys( args ) ) {
		if ( /^(site|siteurl|site_url|property)$/i.test( key ) ) {
			throw new InvalidInput( `${ key }: the property cannot be passed. This deployment only reads its configured property.` );
		}
		if ( ! fields.includes( key ) ) {
			throw new InvalidInput( `${ key }: not a field of ${ tool }. Fields: ${ fields.join( ', ' ) }.` );
		}
	}
}

function oneOf( value: unknown, allowed: string[], field: string ): string {
	if ( typeof value !== 'string' || ! allowed.includes( value ) ) {
		throw new InvalidInput( `${ field }: must be one of ${ allowed.join( ', ' ) }; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

function date( value: unknown, field: string ): string {
	if ( typeof value !== 'string' || ! DATE.test( value ) || Number.isNaN( Date.parse( `${ value }T00:00:00Z` ) ) ) {
		throw new InvalidInput( `${ field }: must be a date as YYYY-MM-DD; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

function integer( value: unknown, field: string, min: number, max: number ): number {
	if ( typeof value !== 'number' || ! Number.isInteger( value ) || value < min || value > max ) {
		throw new InvalidInput( `${ field }: must be a whole number from ${ min } to ${ max }; got ${ JSON.stringify( value ) }.` );
	}
	return value;
}

function text( value: unknown, field: string ): string {
	if ( typeof value !== 'string' || ! value.trim() ) {
		throw new InvalidInput( `${ field }: required, a non-empty string.` );
	}
	return value;
}

// Checks a searchanalytics.query request body and fills the fields left out.
// Errors name the field as Google names it.
export function searchAnalyticsBody( args: Record<string, unknown>, now: number ): Record<string, unknown> {
	known( args, [ 'startDate', 'endDate', 'dimensions', 'type', 'dimensionFilterGroups', 'aggregationType', 'rowLimit', 'startRow', 'dataState' ], 'search_analytics' );
	const endDate = args.endDate === undefined ? dataDate( now ) : date( args.endDate, 'endDate' );
	const startDate = args.startDate === undefined ? addDays( endDate, -27 ) : date( args.startDate, 'startDate' );
	if ( startDate > endDate ) {
		throw new InvalidInput( `startDate: ${ startDate } is after endDate ${ endDate }.` );
	}
	const body: Record<string, unknown> = { startDate, endDate };

	if ( args.dimensions !== undefined ) {
		if ( ! Array.isArray( args.dimensions ) ) {
			throw new InvalidInput( 'dimensions: must be an array, for example ["page","query"].' );
		}
		const dims = args.dimensions.map( ( d, i ) => oneOf( d, DIMENSIONS, `dimensions[${ i }]` ) );
		if ( new Set( dims ).size !== dims.length ) {
			throw new InvalidInput( 'dimensions: each dimension can be listed once.' );
		}
		body.dimensions = dims;
	}
	body.type = args.type === undefined ? 'web' : oneOf( args.type, TYPES, 'type' );
	if ( args.aggregationType !== undefined ) {
		body.aggregationType = oneOf( args.aggregationType, AGGREGATIONS, 'aggregationType' );
	}
	if ( args.dataState !== undefined ) {
		body.dataState = oneOf( args.dataState, DATA_STATES, 'dataState' );
	}
	body.rowLimit = args.rowLimit === undefined ? 1000 : integer( args.rowLimit, 'rowLimit', 1, 25000 );
	if ( args.startRow !== undefined ) {
		body.startRow = integer( args.startRow, 'startRow', 0, Number.MAX_SAFE_INTEGER );
	}

	if ( args.dimensionFilterGroups !== undefined ) {
		if ( ! Array.isArray( args.dimensionFilterGroups ) ) {
			throw new InvalidInput( 'dimensionFilterGroups: must be an array of { groupType, filters }.' );
		}
		body.dimensionFilterGroups = args.dimensionFilterGroups.map( ( group: unknown, g ) => {
			const at = `dimensionFilterGroups[${ g }]`;
			if ( ! group || typeof group !== 'object' || Array.isArray( group ) ) {
				throw new InvalidInput( `${ at }: must be an object { groupType, filters }.` );
			}
			const { groupType, filters, ...rest } = group as Record<string, unknown>;
			if ( Object.keys( rest ).length ) {
				throw new InvalidInput( `${ at }.${ Object.keys( rest )[ 0 ] }: not a field. Fields: groupType, filters.` );
			}
			if ( ! Array.isArray( filters ) || filters.length === 0 ) {
				throw new InvalidInput( `${ at }.filters: must be a non-empty array of { dimension, operator, expression }.` );
			}
			return {
				// Google only has "and".
				groupType: groupType === undefined ? 'and' : oneOf( groupType, [ 'and' ], `${ at }.groupType` ),
				filters: filters.map( ( filter: unknown, f ) => {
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
	return body;
}

const enumOf = ( values: string[] ) => ( { type: 'string', enum: values } );

export const TOOLS: Tool[] = [
	{
		name: 'search_analytics',
		description: `Search Console performance numbers (searchanalytics.query): clicks, impressions, CTR and average position, grouped by any of date, query, page, country, device, searchAppearance. The fields are the API's own request body. Left out: endDate is two days ago, startDate is 27 days before endDate, type is web, rowLimit is 1000. Page through results with startRow (rowLimit at most 25000); an answer with fewer rows than rowLimit is the last page. For a comparison, call it once per period. ${ LIMITS } ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				startDate: { type: 'string', description: 'First day, YYYY-MM-DD (Pacific time, as Search Console counts days).' },
				endDate: { type: 'string', description: 'Last day, YYYY-MM-DD, included.' },
				dimensions: { type: 'array', items: enumOf( DIMENSIONS ), description: 'Group by these, in this order. Leave out for one row of totals.' },
				type: { ...enumOf( TYPES ), description: 'Which search results. Default web.' },
				dimensionFilterGroups: {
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
				},
				aggregationType: { ...enumOf( AGGREGATIONS ), description: 'auto (default), byPage or byProperty. byProperty cannot be combined with the page dimension or a page filter.' },
				rowLimit: { type: 'integer', minimum: 1, maximum: 25000, description: 'Rows to return. Default 1000.' },
				startRow: { type: 'integer', minimum: 0, description: 'Zero-based row to start from, for paging.' },
				dataState: { ...enumOf( DATA_STATES ), description: 'final (default) leaves out days still being counted; all includes them.' },
			},
		},
		run: ( args, google, now ) => google.searchAnalytics( searchAnalyticsBody( args, now ) ),
	},
	{
		name: 'inspect_url',
		description: `What Google's index knows about one URL of the property (urlInspection.index.inspect): index verdict and coverage state, the canonical Google chose and the one the page declares, last crawl time and how it was fetched, robots.txt state, referring URLs and sitemaps, and rich results found. It reports the indexed version, not a live test. Limits: about 2,000 inspections a day and 600 a minute per property. "Request indexing" is not in the API: that button exists only in the Search Console website. ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: [ 'inspectionUrl' ],
			properties: {
				inspectionUrl: { type: 'string', description: 'The full URL to inspect. It must belong to the property.' },
				languageCode: { type: 'string', description: 'Language of the messages in the answer, as BCP-47 (default en-US).' },
			},
		},
		run( args, google ) {
			known( args, [ 'inspectionUrl', 'languageCode' ], 'inspect_url' );
			const url = text( args.inspectionUrl, 'inspectionUrl' );
			if ( ! /^https?:\/\//i.test( url ) ) {
				throw new InvalidInput( 'inspectionUrl: must be a full URL starting with http:// or https://.' );
			}
			return google.inspectUrl( url, args.languageCode === undefined ? undefined : text( args.languageCode, 'languageCode' ) );
		},
	},
	{
		name: 'sitemaps_list',
		description: `The sitemaps submitted for the property (sitemaps.list), with when each was last submitted and downloaded, warnings, errors and how many URLs it holds. ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: { sitemapIndex: { type: 'string', description: 'The URL of a sitemap index, to list only the sitemaps inside it.' } },
		},
		run( args, google ) {
			known( args, [ 'sitemapIndex' ], 'sitemaps_list' );
			return google.sitemapsList( args.sitemapIndex === undefined ? undefined : text( args.sitemapIndex, 'sitemapIndex' ) );
		},
	},
	{
		name: 'sitemaps_get',
		description: `One submitted sitemap (sitemaps.get): last submitted and downloaded, whether it is still being processed, warnings, errors and URL counts. ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: [ 'feedpath' ],
			properties: { feedpath: { type: 'string', description: 'The full URL of the sitemap, for example https://example.com/sitemap.xml.' } },
		},
		run( args, google ) {
			known( args, [ 'feedpath' ], 'sitemaps_get' );
			return google.sitemapsGet( text( args.feedpath, 'feedpath' ) );
		},
	},
	{
		name: 'sitemaps_submit',
		write: true,
		description: `Submit a sitemap for the property (sitemaps.submit). This changes Search Console: it refuses to run unless confirm is true, and Google refuses it unless the deployment's service account is a Full user of the property. ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: [ 'feedpath' ],
			properties: {
				feedpath: { type: 'string', description: 'The full URL of the sitemap to submit.' },
				confirm: { type: 'boolean', description: 'Must be true for the submission to happen. Ask the person first.' },
			},
		},
		async run( args, google ) {
			known( args, [ 'feedpath', 'confirm' ], 'sitemaps_submit' );
			const feedpath = text( args.feedpath, 'feedpath' );
			await google.sitemapsSubmit( feedpath );
			return { submitted: feedpath };
		},
	},
	{
		name: 'sitemaps_delete',
		write: true,
		description: `Remove a sitemap from the property's list (sitemaps.delete). It does not delete the file from the site. This changes Search Console: it refuses to run unless confirm is true, and Google refuses it unless the deployment's service account is a Full user of the property. ${ PROPERTY }`,
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: [ 'feedpath' ],
			properties: {
				feedpath: { type: 'string', description: 'The full URL of the sitemap to remove.' },
				confirm: { type: 'boolean', description: 'Must be true for the removal to happen. Ask the person first.' },
			},
		},
		async run( args, google ) {
			known( args, [ 'feedpath', 'confirm' ], 'sitemaps_delete' );
			const feedpath = text( args.feedpath, 'feedpath' );
			await google.sitemapsDelete( feedpath );
			return { deleted: feedpath };
		},
	},
	{
		name: 'site_info',
		description: 'The property this deployment reads (sites.get) and the permission level its service account has on it: siteRestrictedUser can only read; siteFullUser and siteOwner can also submit and remove sitemaps.',
		inputSchema: { type: 'object', additionalProperties: false, properties: {} },
		run( args, google ) {
			known( args, [], 'site_info' );
			return google.siteInfo();
		},
	},
];
