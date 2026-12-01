import type { LanguageCode } from '../../../shared/types';
import { isDobText } from './fieldRules';
import type { FocusFieldInputType, FocusVaultKey, NamePart } from './types';

interface QuestionInput {
  label: string;
  inputType: FocusFieldInputType;
  vaultKey?: FocusVaultKey;
  namePart?: NamePart;
  isConfirm?: boolean;
  isFollowUp?: boolean;
  consent?: boolean;
}

const VAULT_QUESTIONS: Record<LanguageCode, Record<string, string>> = {
  EN: {
    fullName: 'What is your full name?',
    firstName: 'What is your first name?',
    middleName: 'What is your middle name? (Leave blank if none)',
    lastName: 'What is your last name or surname?',
    email: 'What is your email address?',
    phone: 'What is your mobile or phone number?',
    usn: 'What is your student ID or roll number?',
    institution: 'Which college, school, or organization are you from?',
    dob: 'When were you born? Pick a date from the calendar.',
  },
  HI: {
    fullName: 'आपका पूरा नाम क्या है?',
    firstName: 'आपका पहला नाम क्या है?',
    middleName: 'आपका मध्य नाम क्या है? (नहीं है तो खाली छोड़ें)',
    lastName: 'आपका अंतिम नाम या उपनाम क्या है?',
    email: 'आपका ईमेल पता क्या है?',
    phone: 'आपका मोबाइल या फ़ोन नंबर क्या है?',
    usn: 'आपका रोल नंबर या छात्र आईडी क्या है?',
    institution: 'आपके कॉलेज, स्कूल या संस्थान का नाम क्या है?',
    dob: 'आपकी जन्म तिथि क्या है? कैलेंडर से तारीख चुनें।',
  },
  TA: {
    fullName: 'உங்கள் முழு பெயர் என்ன?',
    firstName: 'உங்கள் முதல் பெயர் என்ன?',
    middleName: 'உங்கள் நடுப் பெயர் என்ன? (இல்லையென்றால் காலியாக விடவும்)',
    lastName: 'உங்கள் கடைசி பெயர் என்ன?',
    email: 'உங்கள் மின்னஞ்சல் முகவரி என்ன?',
    phone: 'உங்கள் கைபேசி எண் என்ன?',
    usn: 'உங்கள் மாணவர் எண் அல்லது பதிவு எண் என்ன?',
    institution: 'உங்கள் கல்லூரி அல்லது பள்ளியின் பெயர் என்ன?',
    dob: 'உங்கள் பிறந்த தேதி என்ன? நாட்காட்டியிலிருந்து தேதியைத் தேர்ந்தெடுக்கவும்.',
  },
  KN: {
    fullName: 'ನಿಮ್ಮ ಪೂರ್ಣ ಹೆಸರು ಏನು?',
    firstName: 'ನಿಮ್ಮ ಮೊದಲ ಹೆಸರು ಏನು?',
    middleName: 'ನಿಮ್ಮ ಮಧ್ಯದ ಹೆಸರು ಏನು? (ಇಲ್ಲದಿದ್ದರೆ ಖಾಲಿ ಬಿಡಿ)',
    lastName: 'ನಿಮ್ಮ ಕೊನೆಯ ಹೆಸರು ಅಥವಾ ಕುಟುಂಬದ ಹೆಸರು ಏನು?',
    email: 'ನಿಮ್ಮ ಇಮೇಲ್ ವಿಳಾಸ ಏನು?',
    phone: 'ನಿಮ್ಮ ಮೊಬೈಲ್ ಅಥವಾ ಫೋನ್ ಸಂಖ್ಯೆ ಏನು?',
    usn: 'ನಿಮ್ಮ ವಿದ್ಯಾರ್ಥಿ ಐಡಿ ಅಥವಾ ರೋಲ್ ಸಂಖ್ಯೆ ಏನು?',
    institution: 'ನಿಮ್ಮ ಕಾಲೇಜು, ಶಾಲೆ ಅಥವಾ ಸಂಸ್ಥೆಯ ಹೆಸರು ಏನು?',
    dob: 'ನಿಮ್ಮ ಜನ್ಮ ದಿನಾಂಕ ಏನು? ಕ್ಯಾಲೆಂಡರ್‌ನಿಂದ ದಿನಾಂಕವನ್ನು ಆಯ್ಕೆಮಾಡಿ.',
  },
  TE: {
    fullName: 'మీ పూర్తి పేరు ఏమిటి?',
    firstName: 'మీ మొదటి పేరు ఏమిటి?',
    middleName: 'మీ మధ్య పేరు ఏమిటి? (లేకపోతే ఖాళీగా వదిలేయండి)',
    lastName: 'మీ ఇంటి పేరు ఏమిటి?',
    email: 'మీ ఈమెయిల్ చిరునామా ఏమిటి?',
    phone: 'మీ మొబైల్ లేదా ఫోన్ నంబర్ ఏమిటి?',
    usn: 'మీ విద్యార్థి ఐడి లేదా రోల్ నంబర్ ఏమిటి?',
    institution: 'మీ కళాశాల, పాఠశాల లేదా సంస్థ పేరు ఏమిటి?',
    dob: 'మీ పుట్టిన తేదీ ఏమిటి? క్యాలెండర్ నుండి తేదీని ఎంచుకోండి.',
  },
};

export function buildPlainQuestion(input: QuestionInput, language: LanguageCode = 'EN'): string {
  const dict = VAULT_QUESTIONS[language] ?? VAULT_QUESTIONS.EN;
  const cleanLabel = input.label.replace(/\s*\(confirm again\)\s*/gi, '').trim();

  if (input.isConfirm) {
    if (language === 'HI') return `कृपया पुष्टि करने के लिए "${cleanLabel}" दोबारा दर्ज करें।`;
    if (language === 'TA') return `உறுதிப்படுத்த "${cleanLabel}" மீண்டும் உள்ளிடவும்.`;
    if (language === 'KN') return `ದೃಢೀಕರಿಸಲು ದಯವಿಟ್ಟು "${cleanLabel}" ಮತ್ತೆ ನಮೂದಿಸಿ.`;
    if (language === 'TE') return `నిర్ధారించడానికి దయచేసి "${cleanLabel}" మళ్లీ నమోదు చేయండి.`;
    return `Please enter "${cleanLabel}" one more time to confirm.`;
  }

  if (input.isFollowUp) {
    if (language === 'HI') return `यदि आपने "अन्य" चुना है, तो यहाँ लिखें (वैकल्पिक)।`;
    if (language === 'TA') return `"மற்றவை" என்பதைத் தேர்ந்தெடுத்திருந்தால் இங்கே எழுதவும் (விருப்பமானது).`;
    if (language === 'KN') return `ನೀವು "ಇತರೆ" ಆಯ್ಕೆ ಮಾಡಿದ್ದರೆ ಇಲ್ಲಿ ಬರೆಯಿರಿ (ಐಚ್ಛಿಕ).`;
    if (language === 'TE') return `మీరు "ఇతర" ఎంచుకున్నట్లయితే ఇక్కడ వ్రాయండి (ఐచ్ఛికం).`;
    return 'Only fill this if you chose "Other" above (optional).';
  }

  if (input.consent) {
    if (language === 'HI') return `पढ़ें और सहमत होने पर बॉक्स पर टिक करें।`;
    if (language === 'TA') return `படித்து சம்மதித்தால் பெட்டியைத் தேர்ந்தெடுக்கவும்.`;
    if (language === 'KN') return `ದಯವಿಟ್ಟು ಓದಿ, ಒಪ್ಪಿದರೆ ಬಾಕ್ಸ್‌ಗೆ ಗುರುತು ಹಾಕಿ.`;
    if (language === 'TE') return `జాగ్రత్తగా చదివి, అంగీకరిస్తే బాక్స్‌పై టిక్ చేయండి.`;
    return 'Read carefully and tick the box yourself if you agree.';
  }

  if (input.inputType === 'date') {
    if (isDobText(cleanLabel)) return dict.dob;
    if (language === 'HI') return `कैलेंडर से "${cleanLabel}" की तारीख चुनें।`;
    if (language === 'TA') return `நாட்காட்டியிலிருந்து "${cleanLabel}" தேதியைத் தேர்ந்தெடுக்கவும்.`;
    return `Pick a date for "${cleanLabel}" from the calendar.`;
  }

  if (input.vaultKey === 'fullName') {
    if (input.namePart === 'first') return dict.firstName;
    if (input.namePart === 'middle') return dict.middleName;
    if (input.namePart === 'last') return dict.lastName;
    return dict.fullName;
  }

  if (input.vaultKey && dict[input.vaultKey]) {
    return dict[input.vaultKey];
  }

  if (input.inputType === 'select' || input.inputType === 'radio') {
    if (language === 'HI') return `"${cleanLabel}" के लिए सबसे सही विकल्प चुनें।`;
    if (language === 'TA') return `"${cleanLabel}" என்பதற்கு சரியான விருப்பத்தைத் தேர்ந்தெடுக்கவும்.`;
    if (language === 'KN') return `"${cleanLabel}" ಗಾಗಿ ಸೂಕ್ತ ಆಯ್ಕೆಯನ್ನು ಆರಿಸಿ.`;
    if (language === 'TE') return `"${cleanLabel}" కోసం సరైన ఎంపికను ఎంచుకోండి.`;
    return `Choose the option that best matches "${cleanLabel}".`;
  }

  if (input.inputType === 'multiselect') {
    if (language === 'HI') return `"${cleanLabel}" के लिए सभी लागू विकल्प चुनें।`;
    if (language === 'TA') return `"${cleanLabel}" என்பதற்கு பொருந்தும் அனைத்தையும் தேர்ந்தெடுக்கவும்.`;
    if (language === 'KN') return `"${cleanLabel}" ಗಾಗಿ ಅನ್ವಯಿಸುವ ಎಲ್ಲಾ ಆಯ್ಕೆಗಳನ್ನು ಆರಿಸಿ.`;
    if (language === 'TE') return `"${cleanLabel}" కోసం వర్తించే అన్ని ఎంపికలను ఎంచుకోండి.`;
    return `Pick all options that apply for "${cleanLabel}".`;
  }

  if (input.inputType === 'checkbox') {
    if (language === 'HI') return `क्या यह लागू होता है: "${cleanLabel}"?`;
    if (language === 'TA') return `இது பொருந்துமா: "${cleanLabel}"?`;
    if (language === 'KN') return `ಇದು ಅನ್ವಯಿಸುತ್ತದೆಯೇ: "${cleanLabel}"?`;
    if (language === 'TE') return `ఇది వర్తిస్తుందా: "${cleanLabel}"?`;
    return `Tick if this applies: "${cleanLabel}".`;
  }

  if (language === 'HI') return `कृपया "${cleanLabel}" दर्ज करें।`;
  if (language === 'TA') return `தயவுசெய்து "${cleanLabel}" உள்ளிடவும்.`;
  if (language === 'KN') return `ದಯವಿಟ್ಟು "${cleanLabel}" ನಮೂದಿಸಿ.`;
  if (language === 'TE') return `దయచేసి "${cleanLabel}" నమోదు చేయండి.`;
  return `Enter your ${cleanLabel.toLowerCase()}.`;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

/**
 * Parse spoken or typed dates like "15 August 2003", "August 15th 2003", or "15/08/2003"
 * into ISO "YYYY-MM-DD" for HTML `<input type="date">`.
 */
export function parseSpokenDate(raw: string): string | null {
  const cleaned = raw.trim().replace(/(\d+)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, ' ');

  // Already YYYY-MM-DD
  const iso = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${dmy[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // "15 August 2003"
  const dayMonthYear = cleaned.match(/^(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})$/);
  if (dayMonthYear) {
    const mm = MONTH_MAP[dayMonthYear[2].toLowerCase()];
    if (mm) {
      return `${dayMonthYear[3]}-${mm}-${dayMonthYear[1].padStart(2, '0')}`;
    }
  }

  // "August 15 2003"
  const monthDayYear = cleaned.match(/^([a-zA-Z]+)\s+(\d{1,2})\s+(\d{4})$/);
  if (monthDayYear) {
    const mm = MONTH_MAP[monthDayYear[1].toLowerCase()];
    if (mm) {
      return `${monthDayYear[3]}-${mm}-${monthDayYear[2].padStart(2, '0')}`;
    }
  }

  return null;
}
