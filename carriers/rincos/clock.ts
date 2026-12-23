/**
 * A place as the forwarder that flies Rincos's parcels writes it: town, state or province in full, and country code
 * ("CHICAGO, ILLINOIS, US"). It dates its rows in Korean time wherever they are: a landing, the clearance and the
 * hand-over in Chicago each stand fifteen hours after the local time another tracker gives for them. The courier
 * abroad ("Melrose Park, IL") keeps its own local time.
 */
export const FORWARDER_PLACE = /^[A-Z][A-Z .'()-]*, [A-Z][A-Z .'()-]{2,}, [A-Z]{2}$/;
export const FORWARDER_ZONE = 'Asia/Seoul';
