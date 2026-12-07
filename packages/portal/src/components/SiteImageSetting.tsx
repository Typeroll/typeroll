import { useState } from 'react';
import MediaPicker from './MediaPicker';

interface Props {
  siteId: string;
  /** Id of the settings form's own named input that is saved, a hidden one. */
  inputId: string;
  /** Id of the choose button, which the field label points at. */
  buttonId: string;
  /** The field's name, for the address field and buttons. */
  label: string;
  value: string;
  /** The note about uploading original images; one field in a group shows it. */
  uploadNote?: boolean;
}

/**
 * An image in Site settings (logo, favicon, home-screen icons), chosen from
 * the media library with a thumbnail, or typed as an address under "Use a
 * URL instead". The settings form posts its own named input as before: this
 * only writes the chosen image address into it, unchanged, and tells the
 * form that the section has unsaved changes.
 */
export default function SiteImageSetting({ siteId, inputId, buttonId, label, value: initial, uploadNote = true }: Props) {
  const [value, setValue] = useState(initial);
  function change(next: string) {
    setValue(next);
    const input = document.getElementById(inputId);
    if (!(input instanceof HTMLInputElement)) return;
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return <MediaPicker id={buttonId} label={label} siteId={siteId} kind="image" value={value} onChange={change} uploadNote={uploadNote} />;
}
