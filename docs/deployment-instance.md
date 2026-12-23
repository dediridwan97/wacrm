# Deployment instance

This fork is deployed as the wacrm instance for Almaz Tour operations.

- Hosting: Vercel project `wacrm` (team dediridwan97), production branch `main`
- Production URL: https://wacrm-alpha-bice.vercel.app
- Database/Auth/Storage: Supabase project `wacrm` (ref `qkxzxnyzxmprdxblvmhd`, Singapore)
- Supabase GitHub integration: Deploy to production ON, working directory `.`
- WhatsApp webhook: https://wacrm-alpha-bice.vercel.app/api/whatsapp/webhook

Secrets live only in Vercel environment variables and the Supabase dashboard.
Never commit `.env.local`, API keys, or tokens to this repository.
