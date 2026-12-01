export interface MatchableOption {
  value: string;
  label: string;
  selector?: string;
}

const SYNONYM_GROUPS: string[][] = [
  ['male', 'm', 'man', 'boy', 'पुरुष', 'ஆண்'],
  ['female', 'f', 'woman', 'girl', 'महिला', 'स्त्री', 'பெண்'],
  ['other', 'non-binary', 'non binary', 'अन्य', 'மற்றவை'],
  ['yes', 'y', 'true', 'agree', 'हाँ', 'हां', 'ஆம்'],
  ['no', 'n', 'false', 'disagree', 'नहीं', 'இல்லை'],
  ['india', 'in', 'ind', 'bharat', 'भारत', 'இந்தியா'],
];

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function synonymGroupFor(value: string): string[] | undefined {
  const norm = normalizeToken(value);
  return SYNONYM_GROUPS.find((group) => group.includes(norm));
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

  if (norm.length >= 3) {
    const partial = options.find((opt) => {
      const val = normalizeToken(opt.value);
      const lbl = normalizeToken(opt.label);
      return (val.length >= 3 && (val.includes(norm) || norm.includes(val))) ||
        (lbl.length >= 3 && (lbl.includes(norm) || norm.includes(lbl)));
    });
    if (partial) return partial;
  }

  return undefined;
}
