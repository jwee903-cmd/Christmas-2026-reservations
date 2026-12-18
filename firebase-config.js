// Firebase web-app config for the Christmas Dinner @ Sea 2026 reservation tool.
// Filled in by Claude after the Firebase project is created — the apiKey is not
// a secret (Firestore security rules are the real access control).
window.FIREBASE_CFG = {
  projectId: "xmas-sea-2026-reservations",
  apiKey: "AIzaSyDuWI3F-vZy_wZ4mihWYHBN2M-wQELNTXA"
};

// Admin accounts: the only emails that can approve staff sign-ups and see the
// Admin panel. Must exactly match the rules published to Firestore (see
// firestore.rules) — update both together if you ever change the admin email.
window.ADMIN_EMAILS = [
  "christmas_dinner@springfield.com"
];
