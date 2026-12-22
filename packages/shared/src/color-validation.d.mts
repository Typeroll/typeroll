export declare const PALETTE_TOKENS: readonly ['primary', 'secondary', 'accent', 'background', 'surface', 'surface_hover', 'text', 'text_light'];
export declare const ON_COLOR_TOKENS: readonly ['on_primary', 'on_secondary', 'on_accent'];
export declare const COLOR_TOKENS: readonly [...typeof PALETTE_TOKENS, ...typeof ON_COLOR_TOKENS];
export declare const OWN_COLOR_KEY_PATTERN: RegExp;
export declare function validColor(value: unknown): value is string;
export declare function ownColorKeyError(key: string): string | null;
