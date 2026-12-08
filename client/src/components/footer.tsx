function Footer() {
    return (
        <footer>
            <div className="glass-panel bg-w rounded-2xl w-fit mx-auto px-6 py-4 flex flex-col mb-8 space-y-2 justify-center items-center t-primary ani-show">
                <p className='text-sm text-neutral-500 font-normal link-line'>
                    <span>
                        © 2026 {process.env.NAME}
                    </span>
                </p>
            </div>
        </footer>
    );
}

export default Footer;
