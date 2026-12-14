import { Request, Response } from "express";

// A share link opened in a browser lands here. The key after # never reaches the server.
export default class ShareLink {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        this.res.status(200).type("text/plain").send(
            "This is a Goaal share link.\n\n" +
            "To work on this goal, open Goaal, choose More > Join shared goal, and paste the whole link, " +
            "including the part after #. Or run: goaal share join \"<link>\"\n\n" +
            "Install Goaal: npm install --global goaal\n"
        );
    }
}
