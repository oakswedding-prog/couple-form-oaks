/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface PhotoSelectionRegistration {
  images: string[];
  errors: unknown[];
}

/**
 * Registers all selected files synchronously so their pending tokens can be
 * written to the answer before compression or upload work begins.
 */
export function registerPhotoSelections<T>(
  existingImages: string[],
  files: T[],
  register: (file: T) => string
): PhotoSelectionRegistration {
  const images = [...existingImages];
  const errors: unknown[] = [];

  for (const file of files) {
    try {
      images.push(register(file));
    } catch (error) {
      errors.push(error);
    }
  }

  return { images, errors };
}
