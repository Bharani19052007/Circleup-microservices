import tls from 'tls';

const options = {
  host: 'db.mrvfopnureooienbeumr.supabase.co',
  port: 5432,
  servername: 'db.mrvfopnureooienbeumr.supabase.co',
  rejectUnauthorized: false // We just want to check if it's reachable and what TLS it uses
};

const socket = tls.connect(options, () => {
  console.log('Connected');
  console.log('Protocol:', socket.getProtocol());
  console.log('Cipher:', socket.getCipher());
  const cert = socket.getPeerCertificate();
  console.log('Subject:', cert.subject);
  console.log('Issuer:', cert.issuer);
  socket.end();
});

socket.on('error', (err) => {
  console.error('Connection failed:', err.message);
});

socket.setTimeout(10000, () => {
  console.error('Connection timed out');
  socket.destroy();
});
