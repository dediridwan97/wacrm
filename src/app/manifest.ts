import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest { return { name:"LabbaikWA", short_name:"LabbaikWA", description:"WhatsApp CRM Almaz Tour", start_url:"/inbox", display:"standalone", background_color:"#ffffff", theme_color:"#171568", icons:[{src:"/icon",sizes:"512x512",type:"image/png"}] }; }
