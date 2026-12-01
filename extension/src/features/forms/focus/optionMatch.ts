export interface MatchableOption {
  value: string;
  label: string;
  selector?: string;
}

const SYNONYM_GROUPS: string[][] = [
  ['male', 'm', 'man', 'boy', 'पुरुष', 'ஆண்', 'ಪುರುಷ'],
  ['female', 'f', 'woman', 'girl', 'महिला', 'स्त्री', 'பெண்', 'ಮಹಿಳೆ'],
  ['transgender', 'trans', 'third gender', 'tg', 't', 'non-binary', 'non binary', 'ट्रांसजेंडर', 'तृतीय लिंग', 'திருநங்கை', 'ತೃತೀಯ ಲಿಂಗ'],
  ['other', 'others', 'अन्य', 'மற்றவை', 'ಇತರೆ'],
  ['yes', 'y', 'true', 'agree', 'हाँ', 'हां', 'ஆம்', 'ಹೌದು'],
  ['no', 'n', 'false', 'disagree', 'नहीं', 'இல்லை', 'ಇಲ್ಲ'],
  ['india', 'in', 'ind', 'bharat', 'भारत', 'இந்தியா', 'ಭಾರತ'],
];

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function synonymGroupFor(value: string): string[] | undefined {
  const norm = normalizeToken(value);
  return SYNONYM_GROUPS.find((group) => group.includes(norm));
}

function hasWholeWordMatch(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\b|\\s)${escaped}(\\b|\\s|$)`, 'i').test(haystack);
}

export function matchOptionByValueOrLabel<T extends MatchableOption>(
  options: readonly T[] | undefined,
  desired: string
): T | undefined {
  if (!options?.length) return undefined;
  const norm = normalizeToken(desired);
  if (!norm) return undefined;

  const exactValue = options.find((opt) => normalizeToken(opt.value) === norm);
  if (exactValue) return exactValue;

  const exactLabel = options.find((opt) => normalizeToken(opt.label) === norm);
  if (exactLabel) return exactLabel;

  const synonyms = synonymGroupFor(norm);
  if (synonyms) {
    const synonymMatch = options.find(
      (opt) =>
        synonyms.includes(normalizeToken(opt.value)) ||
        synonyms.includes(normalizeToken(opt.label))
    );
    if (synonymMatch) return synonymMatch;
  }

  // Whole-word match only so "male" NEVER accidentally matches "female"!
  if (norm.length >= 3) {
    const wordMatch = options.find((opt) => {
      const val = normalizeToken(opt.value);
      const lbl = normalizeToken(opt.label);
      return (
        (val.length >= 3 && (hasWholeWordMatch(val, norm) || hasWholeWordMatch(norm, val))) ||
        (lbl.length >= 3 && (hasWholeWordMatch(lbl, norm) || hasWholeWordMatch(norm, lbl)))
      );
    });
    if (wordMatch) return wordMatch;
  }

  return undefined;
}
