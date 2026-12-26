// Copy this file to config.js, beside index.html, and put your own values in it.
// The address is not a secret by itself: every call also needs a key. Still, do not publish it for no reason.
var ROOM_CONFIG = {
  api: 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec', // deployment B, access "Anyone"
  title: 'Team Room',
  timeZone: '',    // for example 'Europe/Paris'. Empty = the time zone of the phone
  avatars: {}      // optional, for example { 'Agent A': 'avatars/a.webp' }. Without it every agent gets a drawn letter
};
