/**
 * A place as the forwarder that flies Rincos's parcels writes it: town, state or province in full, and country code
 * ("CHICAGO, ILLINOIS, US"). It dates its rows in Korean time wherever they are: a landing, the clearance and the
 * hand-over in Chicago each stand fifteen hours after the local time another tracker gives for them. The courier
 * abroad ("Melrose Park, IL") keeps its own local time.
 */
export const FORWARDER_PLACE = /^[A-Z][A-Z .'()-]*, [A-Z][A-Z .'()-]{2,}, [A-Z]{2}$/;
export const FORWARDER_ZONE = 'Asia/Seoul';

/**
 * A sentence of Colis Privé's, which delivers Rincos's parcels in France: "Votre colis est arrivé sur notre agence régionale
 * de distribution.", "Colis reçu par le distributeur", "Notification Colis MET : email". Its rows name no place and keep
 * its own wall clock, Paris's: read on Seoul's, an arrival Colis Privé dates the 24th came on the 23rd.
 */
export const COLIS_PRIVE_SENTENCE = /\bcolis\b/i;
export const COLIS_PRIVE_ZONE = 'Europe/Paris';
