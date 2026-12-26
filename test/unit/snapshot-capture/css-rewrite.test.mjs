import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hoverChangesLayout, pointerScope, selectorTokens, parseRules, serializeRules, splitSelectorList, mapSelectors, rewriteViewportUnits, rewriteRootSelectors, rewriteInteractionPseudos, detectPseudos,
  dropUnclonableSelectors, rewriteCanvasSelectors, rewriteHostSelectors, rewriteLinkPseudos, rewriteNumberType, rewriteHasPseudos, carryLost, lostName,
} from '../../../src/snapshot/capture/css-rewrite.js';
import { mapHasPseudos, noteHas } from '../../../src/util/selector-rewrite.js';

const vp = { width: 1400, height: 800 };

test('parser round-trips nesting, custom properties with braces, strings and data urls', () => {
  const css = '@import url("a.css");@media (min-width: 10px){.a{color:red}}.b{--x:{a:b};background:url(data:image/png;base64,AA;BB{)}.c{&:hover{color:blue}.d{color:red}}@font-face{font-family:"x;y"}';
  assert.equal(serializeRules(parseRules(css)), css);
  const nodes = parseRules(css);
  assert.deepEqual(nodes.map((n) => n.k), ['stmt', 'group', 'style', 'style', 'opaque']);
});

test('splitSelectorList ignores commas inside functions, attributes and strings', () => {
  assert.deepEqual(splitSelectorList('a, :is(b, c) , [x="1,2"] d'), ['a', ':is(b, c)', '[x="1,2"] d']);
});

test('viewport units become px of the live viewport, also in calc and negative values', () => {
  assert.equal(rewriteViewportUnits('.a{width:50vw;height:100vh;margin:-10vmin;padding:calc(100vw - 20px)}', vp), '.a{width:700px;height:800px;margin:-80px;padding:calc(1400px - 20px)}');
  assert.equal(rewriteViewportUnits('.a{height:100dvh;top:50svh;left:10lvw;width:10vmax}', vp), '.a{height:800px;top:400px;left:140px;width:140px}');
  assert.equal(rewriteViewportUnits('.a{width:1.5vw}', vp), '.a{width:21px}');
});

test('the small and the dynamic viewport have their own height: on a phone vh and lvh do not follow the address bar', () => {
  const phone = { width: 400, height: 850, s: { width: 400, height: 770 }, d: { width: 400, height: 800 } };
  assert.equal(rewriteViewportUnits('.a{height:100vh;top:100lvh;left:100svh;width:100dvh}', phone), '.a{height:850px;top:850px;left:770px;width:800px}');
  assert.equal(rewriteViewportUnits('.a{height:10vmax;top:10svmax;left:10dvmax;width:10dvmin;margin:1svi 1dvb}', phone), '.a{height:85px;top:77px;left:80px;width:40px;margin:4px 8px}');
  assert.equal(rewriteViewportUnits('.a{--x:3xvh;--y:4svx}', phone), '.a{--x:3xvh;--y:4svx}');
});

test('viewport unit rewrite leaves strings, urls and identifiers alone', () => {
  const css = '.a{content:"50vw";background:url(data:image/png;base64,AAA1vwBBB);width:calc(2vw)}.vw{--x:3vh1}';
  const out = rewriteViewportUnits(css, vp);
  assert.ok(out.includes('content:"50vw"'));
  assert.ok(out.includes('base64,AAA1vwBBB'));
  assert.ok(out.includes('width:calc(28px)'));
  assert.ok(out.includes('.vw{--x:3vh1}'));
});

test('root selectors: html, body, :root and html body collapse to .hic-root', () => {
  assert.equal(rewriteRootSelectors('html{a:b}body{c:d}:root{--x:1}'), '.hic-root{a:b}.hic-root{c:d}.hic-root{--x:1}');
  assert.equal(rewriteRootSelectors('html.dark body .x, body > .y{a:b}'), '.hic-root.dark .x, .hic-root > .y{a:b}');
  assert.equal(rewriteRootSelectors('html body p{a:b}'), '.hic-root p{a:b}');
  assert.equal(rewriteRootSelectors('.html-page .body, [data-x=body], .a:not(body){a:b}'), '.html-page .body, [data-x=body], .a:not(.hic-root){a:b}');
  assert.equal(rewriteRootSelectors('@media (min-width:1px){html{a:b}}'), '@media (min-width:1px){.hic-root{a:b}}');
});

test('root rewrite does not touch declarations or url()', () => {
  const css = '.a{font-family:body,html;background:url(body.png)}';
  assert.equal(rewriteRootSelectors(css), css);
});

test('interaction pseudo-classes become classes', () => {
  assert.equal(rewriteInteractionPseudos('a:hover{x:y}'), 'a.hic-hover{x:y}');
  assert.equal(rewriteInteractionPseudos('button:active, input:focus-visible, div:focus-within, p:focus{x:y}'), 'button.hic-active, input.hic-focus-visible, div.hic-focus-within, p.hic-focus{x:y}');
  assert.equal(rewriteInteractionPseudos('.a:not(:hover) > .b:has(:focus){x:y}'), '.a:not(.hic-hover) > .b:has(.hic-focus){x:y}');
  assert.equal(rewriteInteractionPseudos('input:user-invalid{x:y}'), 'input.hic-user-invalid{x:y}');
});

test('pseudo rewrite keeps escaped class names, pseudo-element compounds and attribute values', () => {
  assert.equal(rewriteInteractionPseudos('.hover\\:bg:hover{x:y}'), '.hover\\:bg.hic-hover{x:y}');
  assert.equal(rewriteInteractionPseudos('.x\\:hover{x:y}'), '.x\\:hover{x:y}');
  assert.equal(rewriteInteractionPseudos('a::before:hover{x:y}'), 'a::before:hover{x:y}');
  assert.equal(rewriteInteractionPseudos('[title=":hover"]{x:y}'), '[title=":hover"]{x:y}');
  assert.equal(rewriteInteractionPseudos('.a{color:red;&:hover{color:blue}}'), '.a{color:red;&.hic-hover{color:blue}}');
});

test('detectPseudos reports which interaction pseudo-classes occur', () => {
  assert.deepEqual(detectPseudos('a:hover{} b:focus-visible{}'), { hover: true, active: false, focus: false, focusVisible: true, focusWithin: false, hoverLayout: false });
  assert.deepEqual(detectPseudos('a{} .x\\:hover{}'), { hover: false, active: false, focus: false, focusVisible: false, focusWithin: false, hoverLayout: false });
  assert.equal(detectPseudos('a:focus-within{}').focus, false);
  assert.equal(detectPseudos('a:focus-within{}').focusWithin, true);
});

test('unclonable selectors: :visited and scrollbar pseudo-elements are dropped, other list members stay', () => {
  assert.equal(dropUnclonableSelectors('a:visited{x:y}'), '');
  assert.equal(dropUnclonableSelectors('a:visited, b{x:y}'), 'b{x:y}');
  assert.equal(dropUnclonableSelectors('.s::-webkit-scrollbar{width:15px}.s::-webkit-scrollbar-thumb:hover{a:b}.t{c:d}'), '.t{c:d}');
  assert.equal(dropUnclonableSelectors('@media (min-width:1px){a:visited{x:y}b{z:w}}'), '@media (min-width:1px){b{z:w}}');
});

test('a compound that names the canvas is replaced by the clone root with the same specificity; the subject is left alone', () => {
  const canvas = { matches: (/** @type {string} */ c) => c === 'canvas' || c === 'canvas.chart' || c === '.chart' || c === '#c' };
  assert.equal(rewriteCanvasSelectors('canvas > .a{x:y}', canvas), ':where([data-hic-root]):not(hic-pad) > .a{x:y}');
  assert.equal(rewriteCanvasSelectors('canvas.chart .a{x:y}', canvas), '[data-hic-root]:not(hic-pad) .a{x:y}');
  assert.equal(rewriteCanvasSelectors('#c .a, .chart > .b{x:y}', canvas), ':where([data-hic-root]):not(#hic-pad) .a, [data-hic-root] > .b{x:y}');
  assert.equal(rewriteCanvasSelectors('.canvas, #canvas, canvas-x, canvas{x:y}', canvas), '.canvas, #canvas, canvas-x, canvas{x:y}');
  const names = new Set();
  rewriteCanvasSelectors('canvas[data-Mode=b] .a, .b[title] .c, [lang] canvas, .d[hidden]{x:y}', canvas, names);
  assert.deepEqual([...names], ['data-mode', 'title', 'lang'], 'the attributes tested where the canvas can be: not those of the subject');
});

test(':scope in the clone: the root outside @scope, the scoping root inside; never the canvas by itself', () => {
  const canvas = { matches: (/** @type {string} */ c) => [':scope', 'canvas', '.chart', ':is(.chart)', ':is(:is(.card) > .chart)'].includes(c) }; // `:scope`: any element matches it when asked about itself
  const root = (/** @type {string} */ css) => rewriteCanvasSelectors(rewriteRootSelectors(css), canvas);
  assert.equal(root(':scope > .a{x:y}'), '.hic-root > .a{x:y}');
  assert.equal(root(':scope.dark canvas > .a{:scope &{x:y}}'), '.hic-root.dark :where([data-hic-root]):not(hic-pad) > .a{.hic-root &{x:y}}');
  assert.equal(root('@scope (.card){:scope > .a{x:y}:scope > canvas > .a{x:y}}'), '@scope (.card){:scope > .a{x:y}:scope > :where([data-hic-root]):not(hic-pad) > .a{x:y}}');
  assert.equal(root('@scope (.chart) to (.b){:scope > .a{x:y}}'), '@scope (.chart) to (.b){[data-hic-root] > .a{x:y}}', 'the scoping root is the canvas');
  assert.equal(root('@scope (.card){@scope (:scope > .chart){:scope > .a{x:y}}}'), '@scope (.card){@scope (:scope > .chart){[data-hic-root] > .a{x:y}}}');
  assert.equal(root('@scope{:scope > .a{x:y}}'), '@scope{:scope > .a{x:y}}');
});

test('host selectors map to the canvas shell', () => {
  assert.equal(rewriteHostSelectors(':host{a:b}'), '[data-hic-root]{a:b}');
  assert.equal(rewriteHostSelectors(':host(.x) .y{a:b}'), '[data-hic-root].x .y{a:b}');
  assert.equal(rewriteHostSelectors(':host-context(.dark) .y{a:b}'), '');
});

test('mapSelectors applies to nested style rules', () => {
  const out = mapSelectors('.a{color:red;.b{x:y}}', (s) => s.toUpperCase());
  assert.equal(out, '.A{color:red;.B{x:y}}');
});

test('rewriteLinkPseudos: :link and :any-link become :where(a,area)[href] (same specificity), :visited stays dropped, other pseudo names are untouched', () => {
  assert.equal(rewriteLinkPseudos('a:link{a:b}:any-link{c:d}.x:not(:link) b{e:f}'), 'a:where(a,area)[href]{a:b}:where(a,area)[href]{c:d}.x:not(:where(a,area)[href]) b{e:f}');
  assert.equal(rewriteLinkPseudos('.a::before{content:":link"}.l:linked{a:b}.hover-link{c:d}'), '.a::before{content:":link"}.l:linked{a:b}.hover-link{c:d}');
  assert.equal(dropUnclonableSelectors(rewriteLinkPseudos('a:visited{a:b}a:link, a:visited{c:d}')), 'a:where(a,area)[href]{c:d}');
});

test('rewriteNumberType: [type=number] in any quoting selects by word, other tests and declarations are untouched', () => {
  assert.equal(rewriteNumberType('input[type=number]{a:b}.x [ type = "number" i ]:not([type=\'number\']){c:d}'), 'input[type~=number]{a:b}.x [ type ~= "number" i ]:not([type~=\'number\']){c:d}');
  const same = '[type=text]{a:b}[type^=number]{a:b}[data-type=number]{a:b}.a::before{content:"[type=number]"}[type=numbers]{c:d}';
  assert.equal(rewriteNumberType(same), same);
  assert.equal(rewriteNumberType('.a:in-range, input:not(:out-of-range){a:b}').replace(/\s/g, ''), '.a:is(:in-range,[data-hic-range=in]),input:not(:is(:out-of-range,[data-hic-range=out-of])){a:b}');
});

test('hoverChangesLayout: only paint properties under :hover are paint-only; a box, a display or a custom property is not', () => {
  assert.equal(hoverChangesLayout('li:hover{background:#cfdcf8;color:red;border-color:blue;box-shadow:0 0 2px red;outline:1px solid}'), false);
  assert.equal(hoverChangesLayout('li{padding:4px} li:hover{background-color:red}'), false, 'layout properties outside :hover rules do not count');
  assert.equal(hoverChangesLayout('li:hover{padding:6px}'), true);
  assert.equal(hoverChangesLayout('.m:hover .sub{display:block}'), true);
  assert.equal(hoverChangesLayout('li:hover{--x:1}'), true, 'a custom property can feed anything');
  assert.equal(hoverChangesLayout('li:hover{border:1px solid red}'), true, 'the border shorthand sets a width');
  assert.equal(hoverChangesLayout('@media (min-width:1px){li:hover{transform:scale(1.1)}}'), true, 'inside a group rule');
  assert.equal(hoverChangesLayout('li{&:hover{width:10px}}'), true, 'a nested :hover rule');
  assert.equal(hoverChangesLayout('li:hover{& b{margin:2px}}'), true, 'a rule nested in a :hover rule');
  assert.equal(hoverChangesLayout('li{&:hover{color:red}}'), false);
});

/** the neutral selectors of the :hover rules */
const hoverScope = (css) => pointerScope(css, 'hover')?.map((e) => e.sel) ?? null;

test('hoverScope: each :hover selector made neutral (:is(*) for :hover, pseudo-elements dropped); null where a neutral form cannot stand for the rule', () => {
  assert.deepEqual(hoverScope('#picker button:hover{border-color:red} a{color:red}'), ['#picker button:is(*)']);
  assert.deepEqual(hoverScope('body:hover .x, .y{color:red} .z:hover::before{content:"a:hover"}'), ['body:is(*) .x', '.z:is(*)']);
  assert.deepEqual(hoverScope('@media (min-width: 1px) { .a:hover > .b {color:red} } @layer l { :hover {color:red} }'), ['.a:is(*) > .b', ':is(*)']);
  assert.deepEqual(hoverScope('.a[title="x + y ~ :hover"]:hover{color:red} .b\\:hover{color:red}'), ['.a[title="x + y ~ :hover"]:is(*)'], 'strings, attributes and escapes are not syntax');
  assert.deepEqual(hoverScope('a{color:red} .x:focus{color:red}'), [], 'no :hover rule');
  for (const css of ['.a:not(:hover){color:red}', '.a:is(:hover, .b) c{color:red}', '.a:has(:hover){color:red}', '.a:hover + .b{color:red}', '.a:hover ~ .b{color:red}',
    'li:nth-child(2):hover{color:red}', 'li:first-child:hover{color:red}', ':host(:hover){color:red}', '.a:hover{color:red; & .b{color:blue}}', '.a{& .b:hover{color:red}}',
    '@scope (.card) { .b:hover{color:red} }', '@font-feature-values X { .a:hover {} }']) {
    assert.equal(hoverScope(css), null, css);
  }
});

test('hoverScope: every other pseudo-class is made state-free too (a :hover that counts only with :focus, :active, :checked... must not be filtered by a state that changes without a mutation)', () => {
  assert.deepEqual(hoverScope('.btn:hover:focus{background:red}'), ['.btn:is(*):is(*)'], 'the auditor\'s rule: a "no" while the button had no focus outlived the focus');
  assert.deepEqual(hoverScope('.wrap:focus-within .btn:hover, li:hover:focus-visible, a:active:hover{color:red}'), ['.wrap:is(*) .btn:is(*)', 'li:is(*):is(*)', 'a:is(*):is(*)']);
  assert.deepEqual(hoverScope('input:hover:checked, :root .x:hover:placeholder-shown, :target .y:hover, details:open .z:hover, a:hover:lang(en){color:red}'),
    ['input:is(*):is(*)', ':is(*) .x:is(*):is(*)', ':is(*) .y:is(*)', 'details:is(*) .z:is(*)', 'a:is(*):is(*)']);
  assert.deepEqual(hoverScope('.a:not(:focus):hover, .b:hover:is(.c, :checked){color:red}'), ['.a:is(*):is(*)', '.b:is(*):is(*)'], 'a functional pseudo-class with a state inside goes whole');
  assert.deepEqual(hoverScope('#picker button:not(.on):hover, :where(.dark) li:hover:is(.x, [t=":y"]){color:red}'), ['#picker button:not(.on):is(*)', ':where(.dark) li:is(*):is(.x, [t=":y"])'],
    'a :not() / :is() / :where() of plain tokens is kept (precision: the gallery\'s picker rule still matches nothing in the drawn form)');
  assert.deepEqual(hoverScope('.x\\:focus:hover, .s::-webkit-scrollbar-thumb:hover:window-inactive{color:red}'), ['.x\\:focus:is(*)', '.s:is(*):is(*)'], 'an escaped colon is not a pseudo-class');
});

test('pointerScope `on`: the selector up to each compound that has the pseudo-class, whatever follows it; the same for :active', () => {
  const on = (css, state = 'hover') => pointerScope(css, state)?.map((e) => e.on) ?? null;
  assert.deepEqual(on('.card .btn:hover{color:red}'), ['.card .btn:is(*)']);
  assert.deepEqual(on('.card:hover > .btn:is(.a, .b c) i{color:red}'), ['.card:is(*)'], 'only the compound that looks at the state');
  assert.deepEqual(on('.a:hover:is(.b, .c) .d{color:red}'), ['.a:is(*):is(.b, .c)'], 'a combinator inside an argument does not end the compound');
  assert.deepEqual(on('.a:hover .b:hover .c{color:red}'), ['.a:is(*),.a:is(*) .b:is(*)']);
  assert.deepEqual(on('.a:hover::before, .b[title="x :hover"] .c{color:red}'), ['.a:is(*)']);
  assert.deepEqual(on('.nav a:active, .b:hover{color:red}', 'active'), ['.nav a:is(*)'], 'each state has its own rules');
  assert.deepEqual(on('.b:hover{color:red}', 'active'), []);
  assert.equal(on('.b:not(:active){color:red}', 'active'), null);
});

test('selectorTokens: the tokens the subject and its ancestors must carry (pseudo-class arguments, attributes and namespaced types add none)', () => {
  assert.deepEqual(selectorTokens('#picker button:is(*)'), { subject: ['t:button'], context: ['#picker'] });
  assert.deepEqual(selectorTokens('body:is(*) .x'), { subject: ['.x'], context: ['t:body'] });
  assert.deepEqual(selectorTokens('DIV.Foo#bar[data-x="a b"]:not(.y) > span.z'), { subject: ['t:span', '.z'], context: ['t:div', '.Foo', '#bar'] });
  assert.deepEqual(selectorTokens(':is(*)'), { subject: [], context: [] });
  assert.deepEqual(selectorTokens('svg|rect.q'), { subject: ['.q'], context: [] });
  assert.deepEqual(selectorTokens('.a\\:b .c'), { subject: ['.c'], context: ['.a:b'] });
});

test('mapHasPseudos: each :has() argument as written, strings, escapes and attribute tests not searched', () => {
  const seen = [];
  const out = mapHasPseudos('body:has( #k:checked ) .x:HAS(> .a[title=":has(b)"]) .y\\:has(c) [data-x=":has(d)"]', (arg) => { seen.push(arg); return '[X]'; });
  assert.deepEqual(seen, ['#k:checked', '> .a[title=":has(b)"]']);
  assert.equal(out, 'body[X] .x[X] .y\\:has(c) [data-x=":has(d)"]');
  assert.equal(mapHasPseudos('.a .b', () => 'never'), '.a .b');
});

test('rewriteHasPseudos: :has(X) also matches a marked element, with the specificity of the :has() alone; each argument once, nested rules and @media included', () => {
  const { css, has, hasOn } = rewriteHasPseudos('body:has(#k:checked) #d{color:red}@media (min-width:1px){.w:has(.k),.v:has(#k:checked){color:blue}}.n{&:has(> i){color:green}}');
  assert.deepEqual(has, ['#k:checked', '.k', '> i']);
  assert.deepEqual(hasOn, ['body, .v', '.w', ''], 'the subjects of each argument; a nesting & cannot be told');
  assert.ok(css.includes('body:is(:has(#k:checked),:where([data-hic-has~="h0"])) #d{'));
  assert.ok(css.includes('.w:is(:has(.k),:where([data-hic-has~="h1"])), .v:is(:has(#k:checked),:where([data-hic-has~="h0"]))') || css.includes('.w:is(:has(.k),:where([data-hic-has~="h1"])),.v:is(:has(#k:checked),:where([data-hic-has~="h0"]))'));
  assert.ok(css.includes('&:is(:has(> i),:where([data-hic-has~="h2"]))'));
  assert.ok(css.includes('color:red') && css.includes('color:green'));
  const none = '.a + .b{color:red}';
  assert.deepEqual(rewriteHasPseudos(none), { css: none, has: [], hasOn: [] });
});

test('mapHasPseudos: the subject is the compound around the :has() without its pseudo-classes, or none', () => {
  const subjects = (sel) => { const out = []; mapHasPseudos(sel, (arg, subject) => { out.push([arg, subject]); return ''; }); return out; };
  assert.deepEqual(subjects('.stage:has(> .bar.on) #d'), [['> .bar.on', '.stage']]);
  assert.deepEqual(subjects('html:has(dialog[open]) body .x'), [['dialog[open]', 'html']]);
  assert.deepEqual(subjects(':is(.a, div.b:hover:has(.y)[data-x="1"]) .z'), [['.y', 'div.b[data-x="1"]']], 'inside :is(), pseudo-classes left out, an attribute test after it kept');
  assert.deepEqual(subjects('a:has(b):has(c)'), [['b', 'a'], ['c', 'a']]);
  assert.deepEqual(subjects('.c:not(:has(x)) .d'), [['x', '']], 'alone inside :not(): any element');
  assert.deepEqual(subjects(':root:has(.k) .d'), [['.k', '']]);
  assert.deepEqual(subjects('.a\\:b:has(.k)'), [['.k', '']], 'an escape: not told');
  assert.deepEqual(subjects('.p + .q:has(~ .r)'), [['~ .r', '.q']]);
});

test('noteHas: one index per argument, the subjects joined, none as soon as one compound has none', () => {
  const has = [], on = [];
  assert.equal(noteHas(has, on, '.k', 'body'), 0);
  assert.equal(noteHas(has, on, '.j', '.w'), 1);
  assert.equal(noteHas(has, on, '.k', '.stage'), 0);
  assert.equal(noteHas(has, on, '.k', 'body'), 0);
  assert.deepEqual(on, ['body, .stage', '.w']);
  noteHas(has, on, '.j', '');
  noteHas(has, on, '.j', '.v');
  assert.deepEqual([has, on], [['.k', '.j'], ['body, .stage', '']]);
});

test('carryLost: each empty declaration refers to a custom property of the element, one rule per pseudo-element, the selector in any state', () => {
  const { css, lost } = carryLost('.a:hover, .a::before', 'border-top-style: ; border-width: 1px;');
  assert.deepEqual(lost, [{ on: '.a:is(*)', pseudo: '', props: ['border-top-style'] }, { on: '.a', pseudo: 'before', props: ['border-top-style'] }]);
  assert.ok(css.startsWith('.a:hover{') && css.includes('.a::before{') && css.split('border-width: 1px').length === 3, css);
  for (const rule of lost) assert.ok(css.includes(`border-top-style:var(${lostName(rule, 'border-top-style')})`), css);
  assert.notEqual(lostName(lost[0], 'x'), lostName(lost[1], 'x'));
  assert.deepEqual(carryLost('.a::marker', 'font-size: ;'), { css: '.a::marker{font-size: ;}', lost: [] }, 'a pseudo-element without a computed style everywhere');
});
