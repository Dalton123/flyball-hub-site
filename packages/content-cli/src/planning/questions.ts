type ScoreQuestion = {type:'score'; instructions:string; criteria:string[]};
const score = (instructions:string, criteria:string[]):ScoreQuestion => ({type:'score',instructions,criteria});
const noul = (instructions:string) => ({type:'noul' as const,instructions});
export const thresholds = {yes:0.7,no:0.3,writeable:7};
export const weights = {seo:0.30,relevance:0.25,affiliate:0.20,seasonal:0.15,links:0.10} as const;
export const topicQuestions = {
 seo:score('How strong is the search opportunity shown by the GSC evidence and SERP gap?', ['No evidence of demand or a distinct search gap.', 'Some evidence of demand or a possible search gap.', 'Strong evidence of search demand and a distinct opportunity to improve on results.']),
 relevance:score('How relevant is this topic to flyball and dog-sport readers?', ['The topic is unrelated to dogs or dog sport.', 'The topic helps active dog owners but has a weak flyball connection.', 'The topic directly helps flyball or dog-sport participants.']),
 affiliate:score('How well does this topic fit relevant product recommendations?', ['No relevant product recommendations are apparent.', 'Some relevant products could be mentioned.', 'Specific relevant products are central to the reader’s task.']),
 seasonal:score('How well does this topic fit the stated publication window?', ['The topic is out of season for the window.', 'The topic is useful year round or has an uncertain timing match.', 'The window directly precedes the relevant dated event or seasonal need.']),
 links:score('How valuable are the identified internal links for a reader?', ['No relevant existing pages are identified.', 'One or two relevant existing pages are identified.', 'Several relevant existing pages support a useful reader journey.']),
 dated:noul('Is the topic tied to a dated event within the next three weeks of the stated publication date?'),
 official:noul('Does an official source in the supplied evidence confirm the event date?'),
 duplicate:noul('Does this topic duplicate the purpose of a live page?')
};
export const auditQuestions = {
 quality:score('How useful and complete is this page for its stated reader intent?', ['The page does not provide useful content for the reader.', 'The page gives useful but incomplete guidance.', 'The page provides clear, useful and sufficiently detailed guidance.']),
 freshness:score('How current is the content as evidenced by the page?', ['The page clearly contains obsolete dated information.', 'The page contains information that may need checking or has no clear update evidence.', 'The page is current and does not depend on outdated details.']),
 affiliate:score('How suitable is the page for relevant product recommendations?', ['The page has no apparent product recommendation fit.', 'Some relevant products could help the reader.', 'Specific products are central to the page and its reader intent.']),
 search_links:noul('Does the page contain affiliate links that point to product search results?'),
 stale_products:noul('Does the page contain prices or products that may have become stale?'),
 missing_links:noul('Does the page lack internal links to related Flyball Hub pages?'),
 weak_snippet:noul('Are the title or meta description unlikely to win a search click for the page topic?')
};
export type Verdict = 'yes'|'no'|'uncertain';
export function verdict(p:number):Verdict { if (!Number.isFinite(p)||p<0||p>1) throw new Error('Invalid probability'); return p>thresholds.yes?'yes':p<thresholds.no?'no':'uncertain'; }
// Truth table: duplicate=yes blocks; uncertain duplicate holds; otherwise a confirmed
// imminent event is eligible. Any unknown input holds; all other cases are ineligible.
export function bumpDecision(dated:Verdict,official:Verdict,duplicate:Verdict):'eligible'|'ineligible'|'review' {
 if (duplicate==='yes') return 'ineligible';
 if (duplicate==='uncertain') return 'review';
 if (dated==='no'||official==='no') return 'ineligible';
 if (dated==='uncertain'||official==='uncertain') return 'review';
 return 'eligible';
}

export const relationshipCriteria = {
 distinct: 'The pages answer different searches and serve different reader tasks.',
 complementary: 'Readers benefit from both pages because each answers a separate part of a related task.',
 overlapping: 'The pages share substantial scope, but each has a meaningful angle the other does not cover.',
 same_intent: 'Both pages promise essentially the same answer to the same reader task.',
} as const;
export type Relationship = keyof typeof relationshipCriteria;
export const overlapQuestions = {
 relationship: {
  type:'choice',
  instructions:'What is the relationship between candidate and rival for the target query and any shared search queries? Judge the reader’s underlying task from the titles, openings and headings.',
  criteria:relationshipCriteria,
 },
 one_result:noul('For the target query, would a searcher be satisfied by either page alone?'),
};
