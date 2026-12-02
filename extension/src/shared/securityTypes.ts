export type SecurityThreatCategory = 'phishing' | 'prompt_injection' | 'dark_pattern';

export type SecuritySeverity = 'low' | 'amber' | 'crimson';

export type SecurityRiskLevel = 'safe' | 'caution' | 'danger';

export type SecurityThreatKind =
  // Phishing & social engineering
  | 'punycode_homograph'
  | 'typosquatting_domain'
  | 'brand_subdomain_spoof'
  | 'userinfo_url_trick'
  | 'raw_ip_host'
  | 'suspicious_tld_credentials'
  | 'brand_domain_mismatch'
  | 'cross_origin_form_action'
  | 'insecure_http_form'
  | 'autofill_honeypot'
  | 'bitb_fake_oauth'
  | 'clickfix_clipboard_hijack'
  | 'link_href_mismatch'
  | 'clickjacking_iframe'
  | 'upi_refund_scam'
  | 'kyc_urgency_scam'
  | 'fake_gov_scholarship_portal'
  // Prompt injection
  | 'stealth_unicode_smuggling'
  | 'hidden_prompt_injection'
  | 'visible_prompt_injection'
  | 'metadata_prompt_injection'
  // Dark patterns
  | 'pre_ticked_addon'
  | 'pre_selected_radio'
  | 'fake_urgency'
  | 'confirmshaming'
  | 'cookie_asymmetry'
  | 'emi_distortion'
  | 'roach_motel'
  | 'disguised_ad_cta'
  | 'marketing_opt_in'
  | 'hidden_fee'
  | 'auto_renew';

export interface SecurityThreat {
  id: string;
  category: SecurityThreatCategory;
  kind: SecurityThreatKind;
  severity: SecuritySeverity;
  title: string;
  detail: string;
  selector?: string;
  snippet?: string;
  recommendation?: string;
}

export interface PageSecurityReport {
  url: string;
  hostname: string;
  scannedAt: number;
  riskLevel: SecurityRiskLevel;
  autofillBlocked: boolean;
  autofillBlockReason?: string;
  threats: SecurityThreat[];
  counts: {
    phishing: number;
    promptInjection: number;
    darkPattern: number;
  };
}
