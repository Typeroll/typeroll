// The texts of built-in definitions (a core form action, a bundled tool, a built-in module, a provider's fields)
// in the person's interface language.
//
// The server describes them in English, where the API and its machine readers want them. A component that
// shows one to a person says it by its id: the catalog holds the English under a key made of the ids
// (`forms.action.webhook.field.url`), and the text is translated only while that English is still what the
// server wrote. A definition the catalog does not know (an installed tool, an app's own action, a manifest's
// texts) and a text that has since changed read as they were given. Pure: no catalogs and no server imports.

/** `text` in the language of `t` when `english[key]` is exactly `text`; `text` as given otherwise. */
export function builtInText<Text extends string | undefined>(english: Readonly<Record<string, string>>, t: (key: never) => string, key: string, text: Text): Text | string {
  return text !== undefined && english[key] === text ? (t as (key: string) => string)(key) : text;
}

/** An id as a catalog key segment: `connector:mailchimp` is `connector_mailchimp`. */
export const idKey = (id: string): string => id.replace(/[^A-Za-z0-9_]+/g, '_');
