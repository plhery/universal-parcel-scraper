/** TrackYourParcel's own numbers: TYP, the client's three letters, a letter or digit and eight digits. */
const TRACK_YOUR_PARCEL_NUMBER = /^TYP[A-Z]{3}[A-Z0-9]\d{8}$/;

/** The page with TrackYourParcel's form, and with its links' parameters a parcel's page. */
export const TRACK_YOUR_PARCEL_PAGE = 'https://www.trackyourparcel.eu/';

/** Whether a normalized number is TrackYourParcel's own, which Maersk's parcel page does not know. */
export const isTrackYourParcelNumber = (number: string): boolean => TRACK_YOUR_PARCEL_NUMBER.test(number);
