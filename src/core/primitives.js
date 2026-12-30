/**
 * Zero-dependency core primitives shared across settings, bindings, and classify
 * to keep src/core/* statically acyclic.
 */

export const SPECIAL_GROUPS = Object.freeze({
    DEFAULT: '__default__',
    ALL: '__all__',
    PINNED: '__pinned__',
    UNGROUPED: '__ungrouped__',
    CHARACTER: '__char__',
});

const _zhCollator = typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN')
    : null;

/**
 * Fast cached zh-CN string comparator (10x–30x faster than per-call `localeCompare` on iOS WebKit).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareZhCn(a, b) {
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    if (sa === sb) return 0;
    return _zhCollator ? _zhCollator.compare(sa, sb) : sa.localeCompare(sb, 'zh-CN');
}

/**
 * Strip extension from a character avatar filename (e.g. "Alice.png" -> "Alice").
 * Matches SillyTavern's `getCharaFilename` key used in `world_info.charLore`.
 * @param {string | null | undefined} avatar
 * @returns {string}
 */
export function charaFileName(avatar) {
    return String(avatar ?? '').replace(/\.[^/.]+$/, '');
}

/**
 * Heuristically detect whether a worldbook title contains common NSFW / sensitive
 * keywords that may trigger strict safety refusals on commercial AI models,
 * while avoiding common false positives (e.g. 成人礼 / 领土扩张 / small / entry).
 * @param {string} text
 * @returns {boolean}
 */
export function isPotentiallySensitiveTitle(text) {
    const s = String(text ?? '');
    if (
        /(?:nsfw|18\+|r-?18g?|bdsm|hentai|erotica|erotic|fetish|dirty\s*talk|色情|情色|涩情|黄文|小黄文|肉文|纯肉|肉戏|床戏|车文|车速|开车|肉欲|情欲|色欲|涩欲|色气|涩气|淫荡|淫靡|淫秽|淫乱|淫词|淫语|淫水|淫叫|淫娃|骚话|荤话|下流话|娇喘|浪叫|发骚|发浪|骚货|荡妇|母猪|调教|性爱|性癖|性奴|性交|性侵|性虐|性骚扰|性描写|性行为|性技巧|性器官|性器|生殖器|性高潮|性凝视|性玩具|成人玩具|情趣用品|情趣内衣|恶俗|恶堕|雌堕|涩涩|瑟瑟|色色|涩图|成人向|成人内容|成人描写|高h|h文|擦边|做爱|啪啪|打飞机|飞机杯|名器|撸管|手冲|导管|自渎|跳蛋|震动棒|假阳具|假鸡巴|假肉棒|肛塞|拉珠|贞操锁|贞操带|口球|乳夹|阴夹|阴环|乳环|阳具|阴茎|肉棒|鸡巴|龟头|睾丸|嫩穴|花穴|骚穴|蜜穴|肉洞|穴口|宫口|阴唇|阴道|阴蒂|后庭|前列腺|精液|射精|喷水|潮喷|深喉|吞精|口爆|颜爆|榨精|榨汁|抽插|后入|骑乘位|素股|臀交|无套|寸止|放尿|触手|媚药|催情|春药|发情|情趣|色诱|凌辱|羞辱|拘束|捆绑|绳艺|项圈|恋足|足控|肉偿|强制爱|母狗|肉便器|精盆|肉壶|口交|足交|乳交|肛交|舔乳|舔阴|舔脚|舔足|吮吸乳|乳首|奶头|奶子|揉奶|舔奶|吸奶|爆乳|内射|颜射|中出|潮吹|自慰|手淫|双性|扶她|兽交|轮奸|强奸|迷奸|乱伦|绿帽|绿奴|牛头人|媚黑|产卵|产乳|泌乳|催乳|失禁|露出癖|灌肠|尿道|身体开发|炮友|约炮|一夜情|嫖娼|卖淫|援交|多p|3p|群p|群交|乱交|黄暴|黄腔|肉汤|炖肉|后庭扩张|阴道扩张|工口|里番|重口|猎奇|血腥|虐杀|自残|(?:孕期|孕|羞耻|放置|窒息|露出|捆绑|催眠|电击|尿道|灌肠|黄金|强制)\s*play)/i.test(s)
    ) {
        return true;
    }
    // Short ASCII tokens require non-letter boundaries so words like "small", "smart", "entry", "ignore" never false-positive
    return /(?<![a-z])(?:sm|sex|ntr|porn|smut|lewd|gore)(?![a-z])/i.test(s);
}
