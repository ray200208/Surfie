import { HelpCircle, Lock } from 'lucide-react';
import type { LanguageCode } from '../../../shared/types';
import { ReadAloudButton } from '../../../sidepanel/ReadAloudButton';

interface ApaarHelperCardProps {
  language?: LanguageCode;
}

const APAAR_STEPS_TEXT: Record<LanguageCode, { title: string; steps: string[]; spoken: string }> = {
  EN: {
    title: 'Need help finding your APAAR ID?',
    steps: [
      'Open the DigiLocker app or visit digilocker.gov.in and sign in with your Aadhaar-linked mobile number.',
      'Go to Search Documents and open the Education category.',
      'Select Academic Bank of Credits / APAAR ID and confirm with your consent.',
      'Copy the 12-digit ID directly into the form box on the webpage — Surfie never reads or stores it.',
    ],
    spoken:
      'To find your APAAR ID: open DigiLocker or digilocker.gov.in, go to Search Documents under Education, select Academic Bank of Credits or APAAR ID, and type your 12-digit ID directly into the webpage.',
  },
  HI: {
    title: 'अपनी APAAR ID खोजने में मदद चाहिए?',
    steps: [
      'DigiLocker ऐप खोलें या digilocker.gov.in पर आधार से जुड़े मोबाइल नंबर से लॉग इन करें।',
      'Search Documents में जाकर Education चुनें।',
      'Academic Bank of Credits / APAAR ID खोलें।',
      'अपनी 12-अंकों की APAAR ID सीधे वेबपेज के बॉक्स में लिखें — सर्फी इसे कभी सेव नहीं करता।',
    ],
    spoken:
      'अपनी APAAR ID पाने के लिए DigiLocker ऐप या वेबसाइट खोलें, Education में Academic Bank of Credits चुनें और 12 अंकों की आईडी सीधे फॉर्म में लिखें।',
  },
  TA: {
    title: 'உங்கள் APAAR ID-ஐக் கண்டறிய உதவி தேவையா?',
    steps: [
      'DigiLocker செயலியைத் திறந்து அல்லது digilocker.gov.in-இல் உள்நுழையுங்கள்.',
      'Search Documents -> Education பகுதிக்குச் செல்லுங்கள்.',
      'Academic Bank of Credits / APAAR ID என்பதைத் தேர்ந்தெடுக்கவும்.',
      'உங்கள் 12 இலக்க எண்ணை நேரடியாக இணையதளப் படிவத்தில் தட்டச்சு செய்யவும் — சர்ஃபி அதைச் சேமிக்காது.',
    ],
    spoken:
      'உங்கள் APAAR ID-ஐப் பெற DigiLocker-இல் Education பிரிவில் Academic Bank of Credits தேர்ந்தெடுத்து, 12 இலக்க எண்ணை நேரடியாகப் படிவத்தில் உள்ளிடவும்.',
  },
  KN: {
    title: 'ನಿಮ್ಮ APAAR ID ಹುಡುಕಲು ಸಹಾಯ ಬೇಕೇ?',
    steps: [
      'DigiLocker ಆ್ಯಪ್ ತೆರೆಯಿರಿ ಅಥವಾ digilocker.gov.in ನಲ್ಲಿ ಸೈನ್ ಇನ್ ಮಾಡಿ.',
      'Search Documents -> Education ವಿಭಾಗಕ್ಕೆ ಹೋಗಿ.',
      'Academic Bank of Credits / APAAR ID ಆಯ್ಕೆಮಾಡಿ.',
      'ನಿಮ್ಮ 12-ಅಂಕಿಯ ID ಅನ್ನು ನೇರವಾಗಿ ವೆಬ್‌ಪುಟದ ಬಾಕ್ಸ್‌ನಲ್ಲಿ ನಮೂದಿಸಿ — ಸರ್ಫಿ ಇದನ್ನು ಎಂದಿಗೂ ಉಳಿಸುವುದಿಲ್ಲ.',
    ],
    spoken:
      'ನಿಮ್ಮ APAAR ID ಪಡೆಯಲು DigiLocker ನಲ್ಲಿ Education ವಿಭಾಗದ Academic Bank of Credits ತೆರೆಯಿರಿ ಮತ್ತು 12 ಅಂಕಿಯ ID ಅನ್ನು ನೇರವಾಗಿ ಫಾರ್ಮ್‌ನಲ್ಲಿ ನಮೂದಿಸಿ.',
  },
  TE: {
    title: 'మీ APAAR ID కనుగొనడంలో సహాయం కావాలా?',
    steps: [
      'DigiLocker యాప్ తెరవండి లేదా digilocker.gov.in లో సైన్ ఇన్ చేయండి.',
      'Search Documents -> Education విభాగానికి వెళ్లండి.',
      'Academic Bank of Credits / APAAR ID ఎంచుకోండి.',
      'మీ 12 అంకెల ID ని నేరుగా వెబ్‌పేజీలో నమోదు చేయండి — సర్ఫీ దానిని సేవ్ చేయదు.',
    ],
    spoken:
      'మీ APAAR ID కోసం DigiLocker లో Education విభాగంలోని Academic Bank of Credits తెరిచి 12 అంకెల ID ని నేరుగా ఫారమ్‌లో నమోదు చేయండి.',
  },
};

export default function ApaarHelperCard({ language = 'EN' }: ApaarHelperCardProps) {
  const copy = APAAR_STEPS_TEXT[language] ?? APAAR_STEPS_TEXT.EN;

  return (
    <aside
      aria-label={copy.title}
      className="space-y-2.5 rounded-2xl border border-[#BFDBFE] bg-[#EFF6FF]/80 p-3.5 text-[#0F172A]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#0284C7]" />
          <div>
            <h3 className="text-xs font-bold text-[#0F172A]">{copy.title}</h3>
            <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#D97706]">
              <Lock className="h-2.5 w-2.5" /> Private — Enter Yourself
            </span>
          </div>
        </div>
        <ReadAloudButton text={copy.spoken} language={language} compact label="Read steps" />
      </div>

      <ol className="list-inside list-decimal space-y-1 text-[11px] leading-relaxed text-[#475569]">
        {copy.steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </ol>
    </aside>
  );
}
