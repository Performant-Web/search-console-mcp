// Reads the site's own sitemap files for the list of URLs to inspect.
// A small tolerant reader, not an XML parser: <loc> and <lastmod> inside
// <url> or <sitemap> blocks.

import type { Fetch } from '../google';
import type { SitemapUrl } from './files';

const decode = ( s: string ): string => s.trim().replace( /^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1' ).trim()
	.replace( /&lt;/g, '<' ).replace( /&gt;/g, '>' ).replace( /&quot;/g, '"' ).replace( /&apos;/g, "'" ).replace( /&amp;/g, '&' );

const tag = ( block: string, name: string ): string | undefined => {
	const m = new RegExp( `<${ name }>([\\s\\S]*?)</${ name }>` ).exec( block );
	return m ? decode( m[ 1 ]! ) : undefined;
};

export function parseSitemap( xml: string ): { urls: { loc: string; lastmod?: string }[]; sitemaps: string[] } {
	const urls: { loc: string; lastmod?: string }[] = [];
	for ( const m of xml.matchAll( /<url>([\s\S]*?)<\/url>/g ) ) {
		const loc = tag( m[ 1 ]!, 'loc' );
		if ( loc ) {
			const lastmod = tag( m[ 1 ]!, 'lastmod' );
			urls.push( lastmod ? { loc, lastmod } : { loc } );
		}
	}
	const sitemaps: string[] = [];
	for ( const m of xml.matchAll( /<sitemap>([\s\S]*?)<\/sitemap>/g ) ) {
		const loc = tag( m[ 1 ]!, 'loc' );
		if ( loc ) {
			sitemaps.push( loc );
		}
	}
	return { urls, sitemaps };
}

// Fetches the given sitemap files (and the children of an index), at most
// `maxFiles` requests in all. A file that cannot be read is skipped and
// named in `failed`: the pull goes on with what it has.
export async function readSitemaps( paths: string[], fetcher: Fetch, maxFiles = 4 ): Promise<{ urls: SitemapUrl[]; failed: string[] }> {
	const queue = [ ...new Set( paths ) ];
	const seen = new Set<string>();
	const urls: SitemapUrl[] = [];
	const failed: string[] = [];
	while ( queue.length && seen.size < maxFiles ) {
		const path = queue.shift()!;
		if ( seen.has( path ) ) {
			continue;
		}
		seen.add( path );
		try {
			const res = await fetcher( path, { headers: { 'User-Agent': 'search-console-mcp (daily pull; reads this site\'s own sitemap)' } } );
			if ( ! res.ok ) {
				failed.push( `${ path } (${ res.status })` );
				continue;
			}
			const parsed = parseSitemap( await res.text() );
			for ( const u of parsed.urls ) {
				urls.push( { ...u, sitemap: path } );
			}
			queue.push( ...parsed.sitemaps );
		} catch ( e ) {
			failed.push( `${ path } (${ ( e as Error ).message })` );
		}
	}
	return { urls, failed };
}
